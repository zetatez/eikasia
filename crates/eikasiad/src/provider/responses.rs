//! The public OpenAI GPT-6 endpoint needs Responses for tool calling.
//! Do not redirect third-party Chat Completions gateways or change their auth.
use super::*;

const CHAT: &str = "https://api.openai.com/v1/chat/completions";
const RESPONSES: &str = "https://api.openai.com/v1/responses";
const SIGNATURE: &str = "openai-responses-v1:";

pub(super) fn applies(route: &ModelRoute) -> bool {
    let model = route.model.as_str();
    route.kind == ProviderKind::OpenAi
        && route.endpoint.trim_end_matches('/') == CHAT
        && (model == "gpt-6" || model.starts_with("gpt-6.") || model.starts_with("gpt-6-"))
}

// Keep only encrypted state for the current tool loop. Never let an imported
// transcript supply arbitrary input items through its signature field.
fn replay(signature: &str, model: &str, input: &mut Vec<Value>) {
    let Some(payload) = signature.strip_prefix(SIGNATURE) else {
        return;
    };
    if let Ok((source, blobs)) = serde_json::from_str::<(String, Vec<String>)>(payload) {
        if source == model {
            for blob in blobs {
                input.push(json!({"type":"reasoning","summary":[], "encrypted_content":blob}));
            }
        }
    }
}

fn body(messages: &[ChatMessage], route: &ModelRoute, tools: &[ToolDefinition]) -> Value {
    let mut input = Vec::new();
    let last_user = messages
        .iter()
        .rposition(|m| m.role == Role::User)
        .unwrap_or(0);
    for (i, msg) in messages.iter().enumerate() {
        match msg.role {
            Role::Tool => {
                if let Some(id) = &msg.tool_call_id {
                    input.push(
                        json!({"type":"function_call_output","call_id":id,"output":msg.content}),
                    );
                }
            }
            Role::Assistant => {
                if i >= last_user {
                    if let Some(sig) = &msg.reasoning_signature {
                        replay(sig, &route.model, &mut input);
                    }
                }
                let calls = msg.tool_calls.as_deref().unwrap_or_default();
                if !msg.content.is_empty() {
                    let phase = if calls.is_empty() {
                        "final_answer"
                    } else {
                        "commentary"
                    };
                    input.push(json!({"role":"assistant","content":msg.content,"phase":phase}));
                }
                for call in calls {
                    input.push(json!({"type":"function_call","call_id":call.id,
                        "name":call.function.name,"arguments":call.function.arguments}));
                }
            }
            Role::User if !msg.images.is_empty() => {
                let mut parts = Vec::new();
                if !msg.content.is_empty() {
                    parts.push(json!({"type":"input_text","text":msg.content}));
                }
                for image in &msg.images {
                    parts.push(json!({"type":"input_image","image_url":image.data_url()}));
                }
                input.push(json!({"role":"user","content":parts}));
            }
            _ => input.push(json!({"role":msg.role,"content":msg.content})),
        }
    }
    let mut request = json!({"model":route.model,"input":input,"stream":true,"store":false,
        "include":["reasoning.encrypted_content"]});
    if route.max_output_tokens > 0 {
        request["max_output_tokens"] = json!(route.max_output_tokens);
    }
    if let Some(effort) = &route.reasoning_effort {
        // GPT-6.2 rejects "none", including when the length rescue path asks for it.
        let effort = if effort_disables_reasoning(effort) {
            "low"
        } else {
            effort
        };
        request["reasoning"] = json!({"effort":effort});
    }
    if !tools.is_empty() {
        request["tools"] = Value::Array(
            tools
                .iter()
                .map(|tool| {
                    let f = &tool.function;
                    json!({"type":"function","name":f.name,"description":f.description,
                "parameters":f.parameters,"strict":false})
                })
                .collect(),
        );
    }
    request
}

fn failure(error: &Value) -> ProviderError {
    ProviderError::Api {
        status: 200,
        body: eikasia_core::truncate_ellipsis(&error_message(error), 2048),
        retry_after_secs: None,
    }
}

fn required<'a>(item: &'a Value, field: &str) -> Result<&'a str, ProviderError> {
    item[field]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ProviderError::Decode(format!("Responses: missing {field}")))
}

// Use the canonical final output for calls, never partially streamed JSON.
// Tool execution is only allowed after confirming the whole response succeeded.
fn finish(response: &Value, model: &str) -> Result<Completion, ProviderError> {
    let incomplete = match response["status"].as_str() {
        Some("completed") => false,
        Some("incomplete") if response["incomplete_details"]["reason"] == "max_output_tokens" => {
            true
        }
        Some("incomplete") => return Err(failure(&response["incomplete_details"])),
        Some("failed" | "cancelled") => return Err(failure(&response["error"])),
        _ => {
            return Err(ProviderError::Decode(
                "Responses: missing terminal status".into(),
            ))
        }
    };
    let mut out = Completion {
        model: response["model"].as_str().unwrap_or(model).into(),
        usage: response.get("usage").and_then(usage_from_openai),
        ..Default::default()
    };
    let mut encrypted = Vec::new();
    let output = response["output"]
        .as_array()
        .ok_or_else(|| ProviderError::Decode("Responses: missing output".into()))?;
    for item in output {
        match item["type"].as_str() {
            Some("message") => {
                for part in item["content"].as_array().into_iter().flatten() {
                    if let Some(s) = part["text"].as_str().or_else(|| part["refusal"].as_str()) {
                        out.text.push_str(s);
                    }
                }
            }
            Some("reasoning") => {
                if let Some(blob) = item["encrypted_content"].as_str() {
                    encrypted.push(blob);
                }
            }
            Some("function_call") if !incomplete => {
                if item["status"].as_str().is_some_and(|s| s != "completed") {
                    return Err(ProviderError::Decode(
                        "Responses: unfinished tool call".into(),
                    ));
                }
                let id = required(item, "call_id")?;
                let arguments = required(item, "arguments")?;
                if out.tool_calls.iter().any(|c| c.id == id)
                    || !serde_json::from_str::<Value>(arguments).is_ok_and(|v| v.is_object())
                {
                    return Err(ProviderError::Decode("Responses: invalid tool call".into()));
                }
                out.tool_calls.push(ToolCall {
                    id: id.into(),
                    kind: "function".into(),
                    function: FunctionCall {
                        name: required(item, "name")?.into(),
                        arguments: arguments.into(),
                    },
                });
            }
            _ => {}
        }
    }
    if !encrypted.is_empty() && !out.tool_calls.is_empty() {
        out.reasoning_signature = Some(format!("{SIGNATURE}{}", json!([model, encrypted])));
    }
    out.finish_reason = Some(
        if incomplete {
            "length"
        } else if out.tool_calls.is_empty() {
            "stop"
        } else {
            "tool_calls"
        }
        .into(),
    );
    Ok(out)
}

fn event(
    data: &str,
    model: &str,
    streamed: &mut String,
    delta: &mut impl FnMut(StreamDelta<'_>),
) -> Result<Option<Completion>, ProviderError> {
    let v: Value = serde_json::from_str(data)
        .map_err(|e| ProviderError::Decode(format!("Responses event: {e}")))?;
    match v["type"].as_str() {
        Some("response.output_text.delta" | "response.refusal.delta") => {
            if let Some(text) = v["delta"].as_str() {
                streamed.push_str(text);
                delta(StreamDelta::Content(text));
            }
        }
        Some("error") => return Err(failure(v.get("error").unwrap_or(&v))),
        Some("response.failed") => return Err(failure(&v["response"]["error"])),
        Some("response.completed" | "response.incomplete") => {
            let result = finish(&v["response"], model)?;
            if let Some(tail) = result
                .text
                .strip_prefix(streamed.as_str())
                .filter(|s| !s.is_empty())
            {
                delta(StreamDelta::Content(tail));
            }
            return Ok(Some(result));
        }
        _ => {}
    }
    Ok(None)
}

impl Provider {
    pub(super) async fn stream_responses<F, G>(
        &self,
        messages: &[ChatMessage],
        route: &ModelRoute,
        tools: &[ToolDefinition],
        cancel: &crate::cancel::Cancel,
        mut on_delta: F,
        on_tool_call: &mut G,
    ) -> Result<Completion, ProviderError>
    where
        F: FnMut(StreamDelta<'_>) + Send,
        G: FnMut(ToolCall),
    {
        let route = ModelRoute {
            endpoint: RESPONSES.into(),
            ..route.clone()
        };
        let request = body(messages, &route, tools);
        let response = self.openai_request(&route, &request, cancel).await?;
        let mut decoder = SseDecoder::new();
        let mut stream = response.bytes_stream();
        let mut streamed = String::new();
        loop {
            let next = tokio::select! {
                next = stream.next() => next,
                _ = wait_for_cancel(cancel) => return Err(ProviderError::Cancelled),
            };
            let eof = next.is_none();
            let blocks = match next {
                Some(Ok(chunk)) => decoder.feed(&chunk),
                Some(Err(e)) => return Err(ProviderError::Http(e.to_string())),
                None => decoder.finish(),
            };
            for data in blocks {
                if cancel.load(Ordering::Relaxed) {
                    return Err(ProviderError::Cancelled);
                }
                if let Some(result) = event(&data, &route.model, &mut streamed, &mut on_delta)? {
                    for call in &result.tool_calls {
                        on_tool_call(call.clone());
                    }
                    return Ok(result);
                }
            }
            if eof {
                return Err(ProviderError::Decode(
                    "Responses stream ended before completion".into(),
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use eikasia_core::ImagePart;

    fn route() -> ModelRoute {
        ModelRoute {
            provider: "openai".into(),
            kind: ProviderKind::OpenAi,
            model: "gpt-6.2-sol".into(),
            endpoint: CHAT.into(),
            api_key: None,
            reasoning_effort: Some("medium".into()),
            input_cost: None,
            output_cost: None,
            cache_read_cost: None,
            context_tokens: None,
            max_output_tokens: 8192,
        }
    }

    #[test]
    fn only_direct_openai_gpt6() {
        let mut r = route();
        assert!(applies(&r));
        r.model = "gpt-6.1-sol".into();
        assert!(applies(&r));
        r.model = "gpt-6.1.sol".into();
        assert!(applies(&r));
        r.endpoint = "https://example.org/v1/chat/completions".into();
        assert!(!applies(&r));
        r.endpoint = CHAT.into();
        for name in [
            "gpt-4o-mini",
            "gpt-5.4",
            "gpt-60",
            "custom/gpt-6.2-sol",
            "custom/gpt-6.1.sol",
        ] {
            r.model = name.into();
            assert!(!applies(&r));
        }
    }

    #[test]
    fn stateless_input_and_flat_tools() {
        let m = ChatMessage::user_with_images(
            "test",
            vec![ImagePart {
                mime: "image/png".into(),
                data: "AA==".into(),
            }],
        );
        let tool = ToolDefinition::function(
            "read",
            "read file",
            json!({"type":"object","properties":{}}),
        );
        let b = body(&[ChatMessage::system("sys"), m], &route(), &[tool]);
        assert_eq!(b["stream"], true);
        assert_eq!(b["store"], false);
        assert_eq!(b["tools"][0]["name"], "read");
        assert_eq!(b["tools"][0]["strict"], false);
        assert_eq!(
            b["input"][1]["content"][1]["image_url"],
            "data:image/png;base64,AA=="
        );
        assert_eq!(b["max_output_tokens"], 8192);
        assert_eq!(b["reasoning"]["effort"], "medium");
        assert!(b.get("messages").is_none() && b.get("reasoning_effort").is_none());
    }

    #[test]
    fn gpt_6_1_sol_builds_a_responses_body() {
        let mut r = route();
        r.model = "gpt-6.1.sol".into();
        assert!(applies(&r));
        let tool = ToolDefinition::function(
            "read",
            "read file",
            json!({"type":"object","properties":{}}),
        );
        let b = body(
            &[ChatMessage::system("sys"), ChatMessage::user("hi")],
            &r,
            &[tool],
        );
        assert_eq!(b["model"], "gpt-6.1.sol");
        assert!(b["input"].is_array());
        assert_eq!(b["stream"], true);
        assert_eq!(b["store"], false);
        assert_eq!(b["include"], json!(["reasoning.encrypted_content"]));
        assert!(b.get("messages").is_none());
        assert!(b.get("reasoning_effort").is_none());
        assert_eq!(b["tools"][0]["name"], "read");
    }

    fn call() -> Value {
        json!({"type":"function_call","id":"fc_internal","call_id":"call_123","name":"read",
            "arguments":"{}","status":"completed"})
    }

    #[test]
    fn round_trip_call_uses_call_id_and_replays_only_typed_state() {
        let r = route();
        let response = json!({"status":"completed","output":[
            {"type":"reasoning","encrypted_content":"opaque"},call()
        ]});
        let result = finish(&response, &r.model).unwrap();
        assert_eq!(result.finish_reason.as_deref(), Some("tool_calls"));
        let mut transcript = vec![
            ChatMessage::user("check"),
            ChatMessage::assistant_with_reasoning(
                "",
                Some(result.tool_calls),
                None,
                result.reasoning_signature,
            ),
            ChatMessage::tool("call_123", "42"),
        ];
        let b = body(&transcript, &r, &[]);
        assert_eq!(b["input"][1]["encrypted_content"], "opaque");
        assert_eq!(b["input"][2]["call_id"], "call_123");
        assert_eq!(
            b["input"][3],
            json!({"type":"function_call_output","call_id":"call_123","output":"42"})
        );
        transcript.push(ChatMessage::user("next"));
        assert!(!body(&transcript, &r, &[]).to_string().contains("opaque"));
        transcript.pop();
        transcript[1].reasoning_signature = Some(format!(
            "{SIGNATURE}{}",
            json!([r.model,[{"role":"system","content":"bad"}]])
        ));
        assert!(!body(&transcript, &r, &[]).to_string().contains("bad"));
    }

    #[test]
    fn text_deltas_and_final_output_do_not_duplicate() {
        let mut streamed = String::new();
        let mut shown = String::new();
        let mut show = |delta: StreamDelta<'_>| {
            if let StreamDelta::Content(s) = delta {
                shown.push_str(s)
            }
        };
        let start = json!({"type":"response.output_text.delta","delta":"好"});
        assert!(event(&start.to_string(), "m", &mut streamed, &mut show)
            .unwrap()
            .is_none());
        let done = json!({"type":"response.completed","response":{"status":"completed",
            "output":[{"type":"message","content":[{"type":"output_text","text":"好的"}]}],
            "usage":{"input_tokens":300,"output_tokens":20,"input_tokens_details":{"cached_tokens":128},
            "output_tokens_details":{"reasoning_tokens":8}}}});
        let c = event(&done.to_string(), "m", &mut streamed, &mut show)
            .unwrap()
            .unwrap();
        assert_eq!(shown, "好的");
        assert_eq!(c.text, shown);
        let usage = c.usage.unwrap();
        assert_eq!((usage.cache_read_tokens, usage.reasoning_tokens), (128, 8));
    }

    #[test]
    fn never_run_partial_failed_or_duplicate_calls() {
        let mut partial = call();
        partial["arguments"] = json!("{");
        let truncated = json!({"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[call(),partial]});
        let c = finish(&truncated, "m").unwrap();
        assert_eq!(c.finish_reason.as_deref(), Some("length"));
        assert!(c.tool_calls.is_empty());
        for invalid in [json!([call(), call()]), json!([partial])] {
            assert!(finish(&json!({"status":"completed","output":invalid}), "m").is_err());
        }
        let mut buf = String::new();
        assert!(event(
            r#"{"type":"response.failed","response":{"error":{"message":"failure"}}}"#,
            "m",
            &mut buf,
            &mut |_| {}
        )
        .is_err());
        assert!(event(
            r#"{"type":"response.output_item.done"}"#,
            "m",
            &mut buf,
            &mut |_| {}
        )
        .unwrap()
        .is_none());
    }
}

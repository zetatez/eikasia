import { Suspense, lazy, type ComponentType } from "react";
import { useRuntimeSelector } from "../state/runtime";
import { Panel, EmptyState, LoadingRow } from "./Panel";

function lazyPanel<P extends object>(load: () => Promise<P>, name: keyof P) {
  return lazy(async () => {
    const module = await load();
    return { default: module[name] as unknown as ComponentType<any> };
  });
}

const AgentsPanel = lazyPanel(() => import("../features/AgentsPanel"), "AgentsPanel");
const ApprovalsPanel = lazyPanel(() => import("../features/ApprovalsPanel"), "ApprovalsPanel");
const BrowsePanel = lazyPanel(() => import("../features/BrowsePanel"), "BrowsePanel");
const ContextPanel = lazyPanel(() => import("../features/ContextPanel"), "ContextPanel");
const DetailsPanel = lazyPanel(() => import("../features/DetailsPanel"), "DetailsPanel");
const DiffPanel = lazyPanel(() => import("../features/DiffPanel"), "DiffPanel");
const GitPanel = lazyPanel(() => import("../features/GitPanel"), "GitPanel");
const DoctorPanel = lazyPanel(() => import("../features/DoctorPanel"), "DoctorPanel");
const HelpPanel = lazyPanel(() => import("../features/HelpPanel"), "HelpPanel");
const IntegrationsPanel = lazyPanel(() => import("../features/IntegrationsPanel"), "IntegrationsPanel");
const InterruptPanel = lazyPanel(() => import("../features/InterruptPanel"), "InterruptPanel");
const McpPanel = lazyPanel(() => import("../features/McpPanel"), "McpPanel");
const ModePanel = lazyPanel(() => import("../features/ModePanel"), "ModePanel");
const ModelsPanel = lazyPanel(() => import("../features/ModelsPanel"), "ModelsPanel");
const OpenPanePanel = lazyPanel(() => import("../features/OpenPanePanel"), "OpenPanePanel");
const PairingPanel = lazyPanel(() => import("../features/PairingPanel"), "PairingPanel");
const PickerPanel = lazyPanel(() => import("../features/PickerPanel"), "PickerPanel");
const PluginsPanel = lazyPanel(() => import("../features/PluginsPanel"), "PluginsPanel");
const ProcessesPanel = lazyPanel(() => import("../features/ProcessesPanel"), "ProcessesPanel");
const ProjectsPanel = lazyPanel(() => import("../features/ProjectsPanel"), "ProjectsPanel");
const SchedulesPanel = lazyPanel(() => import("../features/SchedulesPanel"), "SchedulesPanel");
const SearchPanel = lazyPanel(() => import("../features/SearchPanel"), "SearchPanel");
const ForkPanel = lazyPanel(() => import("../features/SessionActionsPanel"), "ForkPanel");
const ImportPanel = lazyPanel(() => import("../features/SessionActionsPanel"), "ImportPanel");
const RenamePanel = lazyPanel(() => import("../features/SessionActionsPanel"), "RenamePanel");
const SettingsPanel = lazyPanel(() => import("../features/SettingsPanel"), "SettingsPanel");
const SharesPanel = lazyPanel(() => import("../features/SharesPanel"), "SharesPanel");
const SidePanel = lazyPanel(() => import("../features/SidePanel"), "SidePanel");
const StatsPanel = lazyPanel(() => import("../features/StatsPanel"), "StatsPanel");
const TasksPanel = lazyPanel(() => import("../features/TasksPanel"), "TasksPanel");
const TerminalPanel = lazyPanel(() => import("../features/TerminalPanel"), "TerminalPanel");
const TextPanel = lazyPanel(() => import("../features/TextPanel"), "TextPanel");
const WorktreePanel = lazyPanel(() => import("../features/WorktreePanel"), "WorktreePanel");

const panelFallback = (
  <div className="modal-backdrop" role="presentation">
    <section
      className="modal panel-normal"
      role="dialog"
      aria-modal="true"
      aria-label="Loading panel"
      tabIndex={-1}
    >
      <LoadingRow label="Loading…" />
    </section>
  </div>
);

function PanelSwitch({ panel, context }: { panel: string; context: Record<string, unknown> }) {
  switch (panel) {
    case "models":
      return <ModelsPanel context={context} />;
    case "context":
      return <ContextPanel context={context} />;
    case "mode":
      return <ModePanel context={context} />;
    case "interrupt":
      return <InterruptPanel context={context} />;
    case "agents":
      return <AgentsPanel context={context} />;
    case "details":
      return <DetailsPanel context={context} />;
    case "worktree":
      return <WorktreePanel context={context} />;
    case "diff":
      return <DiffPanel context={context} />;
    case "git":
      return <GitPanel context={context} />;
    case "search":
      return <SearchPanel context={context} />;
    case "terminal":
      return <TerminalPanel context={context} />;
    case "browse":
      return <BrowsePanel context={context} />;
    case "projects":
      return <ProjectsPanel />;
    case "tasks":
      return <TasksPanel context={context} />;
    case "schedules":
      return <SchedulesPanel />;
    case "integrations":
      return <IntegrationsPanel context={context} />;
    case "shares":
      return <SharesPanel context={context} />;
    case "pairing":
      return <PairingPanel />;
    case "mcp":
      return <McpPanel />;
    case "plugins":
      return <PluginsPanel context={context} />;
    case "picker":
      return <PickerPanel context={context} />;
    case "processes":
      return <ProcessesPanel context={context} />;
    case "side":
      return <SidePanel context={context} />;
    case "approvals":
      return <ApprovalsPanel context={context} />;
    case "stats":
      return <StatsPanel />;
    case "doctor":
      return <DoctorPanel />;
    case "settings":
      return <SettingsPanel />;
    case "help":
      return <HelpPanel context={context} />;
    case "rename":
      return <RenamePanel context={context} />;
    case "fork":
      return <ForkPanel context={context} />;
    case "import":
      return <ImportPanel />;
    case "open-pane":
      return <OpenPanePanel context={context} />;
    case "text":
      return <TextPanel context={context} />;
    default:
      return (
        <Panel title="Unknown panel" onClose={() => undefined}>
          <EmptyState title={`Panel “${panel}” is not available.`} />
        </Panel>
      );
  }
}

export function PanelHost() {
  const panel = useRuntimeSelector((state) => state.ui.panel);
  const context = useRuntimeSelector((state) => state.ui.panelContext);
  if (!panel) return null;
  return (
    <Suspense fallback={panelFallback}>
      <PanelSwitch panel={panel} context={context} />
    </Suspense>
  );
}

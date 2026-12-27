import { useRuntime } from "../state/runtime";
import { AgentsPanel } from "../features/AgentsPanel";
import { ApprovalsPanel } from "../features/ApprovalsPanel";
import { BrowsePanel } from "../features/BrowsePanel";
import { ContextPanel } from "../features/ContextPanel";
import { DetailsPanel } from "../features/DetailsPanel";
import { DiffPanel } from "../features/DiffPanel";
import { DoctorPanel } from "../features/DoctorPanel";
import { HelpPanel } from "../features/HelpPanel";
import { IntegrationsPanel } from "../features/IntegrationsPanel";
import { InterruptPanel } from "../features/InterruptPanel";
import { McpPanel } from "../features/McpPanel";
import { ModePanel } from "../features/ModePanel";
import { ModelsPanel } from "../features/ModelsPanel";
import { OpenPanePanel } from "../features/OpenPanePanel";
import { PairingPanel } from "../features/PairingPanel";
import { PickerPanel } from "../features/PickerPanel";
import { PluginsPanel } from "../features/PluginsPanel";
import { ProcessesPanel } from "../features/ProcessesPanel";
import { ProjectsPanel } from "../features/ProjectsPanel";
import { SchedulesPanel } from "../features/SchedulesPanel";
import { SearchPanel } from "../features/SearchPanel";
import { ForkPanel, ImportPanel, RenamePanel } from "../features/SessionActionsPanel";
import { SettingsPanel } from "../features/SettingsPanel";
import { SharesPanel } from "../features/SharesPanel";
import { SidePanel } from "../features/SidePanel";
import { StatsPanel } from "../features/StatsPanel";
import { TasksPanel } from "../features/TasksPanel";
import { TerminalPanel } from "../features/TerminalPanel";
import { TextPanel } from "../features/TextPanel";
import { WorktreePanel } from "../features/WorktreePanel";
import { Panel, EmptyState } from "./Panel";

export function PanelHost() {
  const { state } = useRuntime();
  const panel = state.ui.panel;
  const context = state.ui.panelContext;
  if (!panel) return null;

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

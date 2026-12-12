// Catches a render error in part of the page so Rosen shows a small "Something went wrong" card
// instead of React unmounting everything (which left a plain black/white screen).
import { Component, type ReactNode } from "react";
import { useT } from "./i18n";

export class ErrorBoundary extends Component<{ children: ReactNode; hint?: "project" }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error("Rosen: part of the page crashed", error);
  }
  render() {
    if (this.state.failed) return <CrashCard hint={this.props.hint} onRetry={() => this.setState({ failed: false })} />;
    return this.props.children;
  }
}

function CrashCard({ hint, onRetry }: { hint?: "project"; onRetry: () => void }) {
  const { t } = useT();
  return (
    <div className="crash-card memory-card" role="alert">
      <p className="crash-title">{t("common.somethingWrong")}</p>
      {hint === "project" && <p className="muted small">{t("projects.crashHint")}</p>}
      <div className="crash-actions">
        <button type="button" className="btn small-btn" onClick={onRetry}>{t("common.retry")}</button>
        <button type="button" className="btn small-btn" onClick={() => window.location.reload()}>{t("common.reload")}</button>
      </div>
    </div>
  );
}

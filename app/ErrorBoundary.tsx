"use client";
import { Component, type ReactNode } from "react";

/**
 * Render guard: one malformed recipe/profile must never blank the
 * whole book. A crashed section shows a plain retry card and the
 * rest of Baking Hub (nav, timers, other recipes) keeps working.
 * The error is logged to the console only — no user data leaves.
 */
export default class ErrorBoundary extends Component<
  { children: ReactNode; label?: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) {
    console.error("baking-hub section failed:", error.name, error.message);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="empty-state" role="alert">
        <h2>{this.props.label ?? "That part did not load"}</h2>
        <p>Something in this section could not be shown. Your recipes,
          pantry and timers are untouched.</p>
        <div className="empty-actions">
          <button type="button" className="btn btn-primary"
            onClick={() => this.setState({ failed: false })}>Try again</button>
          <button type="button" className="btn"
            onClick={() => window.location.reload()}>Reload Baking Hub</button>
        </div>
      </section>
    );
  }
}

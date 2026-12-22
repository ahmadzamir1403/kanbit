import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="p-4 text-sm">
        Couldn?t display this view.{' '}
        <button className="underline" onClick={() => this.setState({ failed: false })}>Retry</button>
        <button className="ml-3 underline" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}

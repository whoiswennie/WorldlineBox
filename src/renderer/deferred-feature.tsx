import { Component, createElement, lazy, Suspense, type ReactNode } from 'react';
import { useT } from './i18n';

function FeatureFailure({ retry }: { retry(): void }) {
  const t = useT();
  return <div className="feature-loading feature-failure" role="alert">
    <span>{t('appNavigation.moduleFailed')}</span>
    <button type="button" onClick={retry}>{t('common.retry')}</button>
  </div>;
}

function FeatureLoading() {
  const t = useT();
  return <div className="feature-loading" role="status">
    <span className="feature-loading-dot" aria-hidden="true" />{t('appNavigation.opening')}
  </div>;
}

/** Keep failures local to one module so the rail and other mounted views survive. */
export function deferredFeature<P extends object>(load: () => Promise<{ default: (props: P) => ReactNode }>) {
  const initial = { View: lazy(load), failed: false };
  return class DeferredFeature extends Component<P, typeof initial> {
    override state = initial;
    static getDerivedStateFromError() { return { failed: true }; }
    // React.lazy caches a rejection on the component type, even after the
    // underlying feature loader has discarded the failed promise.
    retry = () => this.setState({ View: lazy(load), failed: false });
    override render() {
      if (this.state.failed) return <FeatureFailure retry={this.retry} />;
      return <Suspense fallback={<FeatureLoading />}>
        {createElement(this.state.View, this.props)}
      </Suspense>;
    }
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApplicationNetworkState, WorldlineBoxApplicationNetworkApi } from '../../shared/application-network';
import { Icon } from '../Icons';
import { useT } from '../i18n';
import { Button } from '../ui';
import { NetworkSettings, type NetworkRunRequest } from './NetworkSettings';
import '../launcher/launcher.css';
import './application-network.css';

/** This module connects directly to the application network service, without activating DSH or Assets. */
export function ApplicationNetworkPage({ api }: { readonly api?: WorldlineBoxApplicationNetworkApi }) {
  const t = useT();
  const [network, setNetwork] = useState<ApplicationNetworkState>();
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const generation = useRef(0);
  const invalidate = useCallback(() => { generation.current++; }, []);
  const accept = useCallback((next: ApplicationNetworkState, current = true) => {
    setNetwork(previous => previous && (previous.revision > next.revision ||
      (!current && previous.revision === next.revision)) ? previous : next);
    setError('');
  }, []);
  const send = useCallback<NetworkRunRequest>(async request => {
    if (!api) return { ok: false, error: t('appNetwork.unavailable') };
    try {
      return await api.request(request);
    } catch (cause) {
      return { ok: false, error: cause instanceof Error ? cause.message : t('launcher.errorFallback') };
    }
  }, [api, t]);
  const run = useCallback<NetworkRunRequest>(async request => {
    const started = generation.current;
    const response = await send(request);
    if (response.ok && response.state) accept(response.state, started === generation.current);
    return response;
  }, [send, accept]);
  const refresh = useCallback(() => {
    const started = ++generation.current;
    return send({ type: 'state' }).then(result => {
      if (started !== generation.current) return;
      setRefreshing(false);
      if (result.ok && result.state) accept(result.state);
      else setError(result.ok ? t('appNetwork.unavailable') : result.error);
    });
  }, [send, accept, t]);
  useEffect(() => {
    if (!api) return;
    const unsubscribe = api.onChanged(next => {
      // Diagnostic changes can share a revision with a pending snapshot.
      invalidate();
      setRefreshing(false);
      accept(next);
    });
    void refresh();
    return () => { invalidate(); unsubscribe(); };
  }, [api, accept, invalidate, refresh]);
  return <section className="application-network" aria-label={t('appNavigation.network')} data-application-network>
    <header className="launcher-titlebar">
      <div className="launcher-titlebar-heading"><Icon name="network" size={19} /><strong>{t('appNavigation.network')}</strong><span>{t('appNetwork.subtitle')}</span></div>
      <Button disabled={!api || refreshing} loading={refreshing} iconName="refresh" onClick={() => { setRefreshing(true); void refresh(); }} variant="quiet">{t('launcher.refresh')}</Button>
    </header>
    <main className="launcher-main">
      {error ? <div className="launcher-page"><p className="launcher-network-error" role="alert">{error}</p></div> : null}
      {!api ? <div className="launcher-page"><h1>{t('appNavigation.network')}</h1><p role="status">{t('appNetwork.unavailable')}</p></div>
        : !network && error ? null : <NetworkSettings network={network} run={run} />}
    </main>
  </section>;
}

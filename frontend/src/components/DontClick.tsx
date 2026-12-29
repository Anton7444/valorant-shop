import { useText } from '../context/useText';
import { useEffect, useState } from 'react';
import { request } from '../api/client';

export default function DontClick({ owner }: { owner: boolean }) {
  const tr = useText();
  const [domains, setDomains] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!owner) return;
    let active = true;
    request<{ domains: string[] }>('/api/account/admin/redirect-domains')
      .then((result) => { if (active) { setDomains(result.domains.join('\n')); setLoaded(true); } })
      .catch(() => { if (active) setMessage('Could not load the domain list.'); });
    return () => { active = false; };
  }, [owner]);

  async function go() {
    setBusy(true);
    setMessage('');
    try {
      const result = await request<{ domain: string | null }>('/api/redirect-domain');
      if (result.domain) window.location.assign(/^https?:\/\//.test(result.domain) ? result.domain : `https://${result.domain}`);
      else setMessage('The domain list is empty.');
    } catch {
      setMessage('Could not select a domain.');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setMessage('');
    try {
      const result = await request<{ domains: string[] }>('/api/account/admin/redirect-domains', {
        method: 'PUT', body: JSON.stringify({ domains: domains.split('\n').map((s) => s.trim()).filter(Boolean) }),
      });
      setDomains(result.domains.join('\n'));
      setMessage('Saved.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save the domain list.');
    } finally {
      setBusy(false);
    }
  }

  const button = 'rounded-sm border border-border px-4 py-2 text-xs font-semibold uppercase tracking-wider text-text-primary transition-colors hover:border-accent-red disabled:opacity-50';
  return (
    <div className="space-y-4">
      <button type="button" className={button} disabled={busy} onClick={go}>{tr('Don\'t click this button')}</button>
      {owner && loaded && <div className="space-y-2">
        <label htmlFor="redirect-domains" className="block text-sm text-text-primary">{tr('Redirect domains or links (one per line)')}</label>
        <textarea id="redirect-domains" value={domains} onChange={(event) => setDomains(event.target.value)} rows={5}
          className="w-full rounded-sm border border-border bg-bg-secondary p-2 text-sm text-text-primary" placeholder={'example.com\nhttps://rb.gy/abc123'} />
        <button type="button" className={button} disabled={busy} onClick={save}>{tr('Save domains')}</button>
      </div>}
      {message && <p role="status" className="text-sm text-text-secondary">{tr(message)}</p>}
    </div>
  );
}

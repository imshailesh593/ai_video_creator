import { useTable } from '@refinedev/core';
import { Page, Pager, Status, useAction } from './ui';

interface Render {
  id: string; title: string; email: string | null; resolution: string; videoModel: 'VEO' | 'OMNI'; status: string; error: string | null;
  creditCost: number; clipsDone: number; clipsTotal: number; createdAt: string;
}

const statuses = ['QUEUED', 'GENERATING', 'STITCHING', 'COMPLETED', 'FAILED', 'BLOCKED'];

export function Renders() {
  const { result, tableQuery, currentPage, setCurrentPage, pageCount, setFilters } = useTable<Render>({
    resource: 'renders',
    syncWithLocation: false,
  });
  const { run, error, busy } = useAction();

  return (
    <Page
      title="Videos"
      error={error || tableQuery.error?.message}
      actions={
        <>
          <button className="btn-quiet" onClick={() => tableQuery.refetch()}>Refresh</button>
          <select
            className="field max-w-48" aria-label="Filter by status"
            onChange={(e) => {
              setFilters([{ field: 'status', operator: 'eq', value: e.target.value }]);
              setCurrentPage(1);
            }}
          >
            <option value="">All statuses</option>
            {statuses.map((s) => <option key={s}>{s}</option>)}
          </select>
        </>
      }
    >
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>Created</th><th>Video</th><th>Size</th><th>Model</th><th>Credits</th><th>Status</th><th /></tr></thead>
          <tbody>
            {result.data.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{new Date(r.createdAt).toLocaleString('en-IN')}</td>
                <td>{r.title}<span className="block text-xs text-stone-500">{r.email}</span></td>
                <td>{r.resolution}</td>
                <td>{r.videoModel === 'VEO' ? 'Veo 3.1 Lite' : 'Gemini Omni'}</td>
                <td>{r.creditCost}</td>
                <td>
                  <Status value={r.status} /> <span className="text-xs whitespace-nowrap text-stone-500">{r.clipsDone}/{r.clipsTotal} clips</span>
                  {r.error && <span className="block max-w-xs text-xs text-red-700">{r.error}</span>}
                </td>
                <td>
                  {['QUEUED', 'GENERATING', 'STITCHING'].includes(r.status) && (
                    <button className="btn-quiet" disabled={busy} onClick={() => window.confirm('Cancel this video and return the credits?') && run('POST', `/admin/renders/${r.id}/cancel`)}>
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!result.data.length && !tableQuery.isLoading && <p className="p-3 text-sm text-stone-500">No videos.</p>}
        <Pager page={currentPage} pages={pageCount} go={setCurrentPage} />
      </div>
    </Page>
  );
}

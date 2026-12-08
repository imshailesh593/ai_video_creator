import { useTable } from '@refinedev/core';
import { Page, Pager } from './ui';

interface Entry { id: string; actorId: string | null; action: string; target: string; detail: unknown; createdAt: string }

export function Audit() {
  const { result, tableQuery, currentPage, setCurrentPage, pageCount } = useTable<Entry>({
    resource: 'audit',
    syncWithLocation: false,
  });
  return (
    <Page title="Audit log" error={tableQuery.error?.message}>
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>When</th><th>Action</th><th>Target</th><th>By</th><th>Detail</th></tr></thead>
          <tbody>
            {result.data.map((e) => (
              <tr key={e.id}>
                <td className="whitespace-nowrap">{new Date(e.createdAt).toLocaleString('en-IN')}</td>
                <td>{e.action}</td>
                <td className="font-mono text-xs">{e.target}</td>
                <td className="font-mono text-xs">{e.actorId ?? 'system'}</td>
                <td className="font-mono text-xs break-all">{JSON.stringify(e.detail)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager page={currentPage} pages={pageCount} go={setCurrentPage} />
      </div>
    </Page>
  );
}

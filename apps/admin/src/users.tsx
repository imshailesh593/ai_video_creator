import { date } from '@avp/client';
import { useTable } from '@refinedev/core';
import { Page, Pager, Status, useAction } from './ui';

interface User {
  id: string; name: string | null; email: string | null; role: string; status: string; createdAt: string;
  wallet: { balance: number } | null;
  referredBy: { email: string | null } | null;
  payoutProfile: { legalName: string; panLast4: string; accountMasked: string; verifiedAt: string | null } | null;
  _count: { referrals: number };
}

export function Users() {
  const { result, tableQuery, currentPage, setCurrentPage, pageCount, setFilters } = useTable<User>({
    resource: 'users',
    syncWithLocation: false,
  });
  const { run, error, busy } = useAction();

  function adjust(user: User) {
    const delta = Number(window.prompt(`Credits to add for ${user.email} (negative to remove)`));
    if (Number.isInteger(delta) && delta !== 0) void run('POST', `/admin/users/${user.id}/credits`, { delta });
  }

  return (
    <Page
      title="Users"
      error={error || tableQuery.error?.message}
      actions={
        <input
          className="field max-w-xs" placeholder="Search name or email" aria-label="Search users"
          onChange={(e) => {
            setFilters([{ field: 'search', operator: 'contains', value: e.target.value }]);
            setCurrentPage(1);
          }}
        />
      }
    >
      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>User</th><th>Joined</th><th>Credits</th><th>Referrals</th><th>Payout details</th><th>Status</th><th /></tr></thead>
          <tbody>
            {result.data.map((u) => (
              <tr key={u.id}>
                <td>
                  {u.name}
                  <span className="block text-xs text-stone-500">{u.email}{u.role === 'ADMIN' && ' · admin'}</span>
                  {u.referredBy && <span className="block text-xs text-stone-500">referred by {u.referredBy.email}</span>}
                </td>
                <td>{date(u.createdAt)}</td>
                <td>{u.wallet?.balance ?? 0}</td>
                <td>{u._count.referrals}</td>
                <td>
                  {u.payoutProfile ? (
                    <>
                      {u.payoutProfile.legalName}
                      <span className="block text-xs text-stone-500">PAN …{u.payoutProfile.panLast4} · {u.payoutProfile.accountMasked}</span>
                      {u.payoutProfile.verifiedAt ? (
                        <span className="text-xs text-green-700">Verified</span>
                      ) : (
                        <button
                          className="btn-quiet mt-1" disabled={busy}
                          onClick={() => window.confirm(`Verify payout details for ${u.email}?`) && run('POST', `/admin/users/${u.id}/verify-payout-profile`)}
                        >
                          Verify
                        </button>
                      )}
                    </>
                  ) : '—'}
                </td>
                <td><Status value={u.status} /></td>
                <td className="space-x-2 whitespace-nowrap">
                  <button className="btn-quiet" disabled={busy} onClick={() => adjust(u)}>Credits</button>
                  <button
                    className="btn-quiet" disabled={busy}
                    onClick={() => {
                      const status = u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
                      const warning = status === 'SUSPENDED' ? ' Any paid plan is cancelled, and reactivating does not bring it back.' : '';
                      if (window.confirm(`Set ${u.email} to ${status}?${warning}`)) void run('PATCH', `/admin/users/${u.id}`, { status });
                    }}
                  >
                    {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager page={currentPage} pages={pageCount} go={setCurrentPage} />
      </div>
    </Page>
  );
}

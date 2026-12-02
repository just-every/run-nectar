import type { D1Database, D1Sql } from '../../modules/import-kit/src/d1/index'
import type { Row } from '../core'

// The roster is an owner-reviewed site-wide role mapping. A Chargebee Finance
// Executive is read/export only in Nectar, never a finance approver.
const roles = new Map([['Finance Executive', 'accountant'], ['Customer Support', 'support'], ['Sales Manager', 'sales']])
export function chargebeeStaffValue(row: Row) {
  if (row.status.toLowerCase() !== 'active') return 'only active site team members receive sign-in access'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.id) || row.id.length > 200 || !row.name || row.name.length > 120) return 'invalid staff email or display name'
  const role = row.nectarRole || roles.get(row.role)
  if (!row.role || !['accountant', 'collections', 'sales', 'support', 'developer', 'finance'].includes(role)) return 'source role needs an explicit owner access decision'
  return { email: row.id, name: row.name, role }
}

const sql = (sql: string, ...params: unknown[]): D1Sql => ({ sql, params })
const members = "FROM nc_members m LEFT JOIN oa_operators o ON o.email=m.email WHERE m.id GLOB 'cb-staff-*'"
const unused = "m.status='active' AND m.updated_at=m.created_at AND o.status='active' AND o.role='member' AND o.version=1 AND o.display_name=m.name AND NOT EXISTS(SELECT 1 FROM oa_sessions WHERE operator_id=o.id) AND NOT EXISTS(SELECT 1 FROM oa_tokens WHERE operator_id=o.id)"

export const staffTarget = {
  async read(db: D1Database, id: string) {
    const row = await db.prepare('SELECT m.email,m.name,m.role,o.id AS revision, (' + unused + ') AS untouched ' + members + ' AND m.id=?').bind(id).first<Row>()
    if (row) return { revision: row.revision ?? '', value: { email: row.email, name: row.name, role: row.role, ...(!row.untouched ? { dependents: 'access changed or used' } : {}) } }
  },
  matches(value: Row, id: string, revision: string) {
    return sql('EXISTS(SELECT 1 ' + members + ' AND m.id=? AND m.email=? AND m.name=? AND m.role=? AND o.id=? AND ' + unused + ')',
      id, value.email, value.name, value.role, revision)
  },
  absent: (id: string) => sql('NOT EXISTS(SELECT 1 FROM nc_members WHERE id=?)', id),
  write(value: Row, id: string, revision: string) {
    const at = Date.now()
    return [
      sql("INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at) VALUES(?,?,?,'member','active',1,?)", revision, value.email, value.name, at),
      sql("INSERT INTO nc_members(id,email,name,role,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)", id, value.email, value.name, value.role, at, at),
    ]
  },
  remove: (id: string) => [
    sql("DELETE FROM oa_operators WHERE role='member' AND email=(SELECT email FROM nc_members WHERE id=?)", id),
    sql('DELETE FROM nc_members WHERE id=?', id),
  ],
  ids: async (db: D1Database) => (await db.prepare('SELECT m.id ' + members).all<{ id: string }>()).results.map(row => row.id),
  count: '(SELECT COUNT(*) ' + members + ')',
}

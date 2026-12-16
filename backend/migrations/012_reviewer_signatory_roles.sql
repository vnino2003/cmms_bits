-- docs/20: Technical reviewer and Authorized signatory are roles again (six roles).
-- Additive only: whoever was authorized keeps exactly that ability, now as a role. The earlier
-- authorization and scope rows are kept (scopes still say which document kinds a signatory signs).
insert into user_roles (user_id, role, basis, granted_by, granted_at)
select distinct on (a.user_id) a.user_id, 'reviewer', 'Converted from technical-review authorization: ' || a.basis, a.granted_by, a.granted_at
  from staff_authorizations a join users u on u.id = a.user_id
 where a.kind = 'technical_review' and a.revoked_at is null and u.kind = 'provider'
 order by a.user_id, a.granted_at
on conflict (user_id, role) do nothing;

insert into user_roles (user_id, role, basis, granted_by, granted_at)
select distinct on (g.user_id) g.user_id, 'signatory', 'Converted from signatory scope: ' || g.basis, g.granted_by, g.granted_at
  from signatory_scopes g join users u on u.id = g.user_id
 where g.revoked_at is null and u.kind = 'provider'
 order by g.user_id, g.granted_at
on conflict (user_id, role) do nothing;

insert into audit_logs (actor_user_id, action, record_kind, record_id, data)
select null, 'user.role_converted', 'user', r.user_id::text, json_build_object('role', r.role, 'basis', r.basis, 'migration', '012')::jsonb
  from user_roles r where r.basis like 'Converted from %' and r.role in ('reviewer', 'signatory');

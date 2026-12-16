import { Hono } from 'hono';
import { z } from 'zod';
import { CLIENT_AUTHORITY_KINDS } from '@bsp/shared';
import { assertInScope, canReadOffice, canReadQuotations, canReadRequests, has, hasAuthority, isProvider, requirePerm, requireRead, scopeClause } from '../core/access';
import { audit } from '../core/audit';
import { notify, providerUsersWith } from '../core/notify';
import { ApiError, forbidden, invalid, notFound } from '../http/errors';
import { clientIp, me, tx, type AppEnv } from '../http/context';
import { body, isoDate, param, reqText, text, uuid } from '../http/validate';
import { assertSitesOfOrg, authoritySchema } from './admin';

export const clientRoutes = new Hono<AppEnv>()
  /* ---------------------------------------------------------- organizations */
  .get('/', async (c) => {
    const u = me(c);
    // Office staff; account administrators also need the names to set a staff member's client scope.
    requireRead(canReadOffice(u) || has(u, 'users.manage'));
    const s = (c.req.query('q') ?? '').trim();
    return tx(c, async (q) => {
      const params: unknown[] = [s];
      const rows = await q.query(
        `select o.id, o.code, o.name, o.kind, o.address, o.contact_phone, o.is_active, o.created_at,
                (select count(*)::int from sites s where s.client_org_id = o.id) as site_count,
                (select count(*)::int from client_equipment e where e.client_org_id = o.id) as equipment_count,
                (select count(*)::int from service_jobs j where j.client_org_id = o.id and j.status not in ('closed','closed_with_exception','cancelled')) as open_jobs,
                (select max(j.created_at) from service_jobs j where j.client_org_id = o.id) as last_job_at
           from client_orgs o where ($1 = '' or (o.name || ' ' || o.code) ilike '%' || $1 || '%') and ${scopeClause(u, params, 'o.id')} order by o.name`,
        params,
      );
      return c.json({ items: rows });
    });
  })
  .post('/', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const input = await body(
      c,
      z.object({
        code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9-]+$/, 'Use capital letters, digits and dashes'),
        name: reqText(200),
        kind: z.enum(['hospital', 'clinic', 'laboratory', 'other']).default('hospital'),
        address: text(500).default(''),
        contact_phone: text(50).default(''),
        first_site: reqText(200),
      }),
    );
    return tx(c, async (q) => {
      const [o] = await q.query<{ id: string }>('insert into client_orgs (code, name, kind, address, contact_phone) values ($1,$2,$3,$4,$5) returning id', [
        input.code,
        input.name,
        input.kind,
        input.address,
        input.contact_phone,
      ]);
      await q.query('insert into sites (client_org_id, name, address) values ($1,$2,$3)', [o!.id, input.first_site, input.address]);
      await audit(q, u.id, 'client.created', 'client_org', o!.id, o!.id, input, clientIp(c));
      return c.json({ id: o!.id }, 201);
    });
  })
  .get('/:id', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    requireRead(canReadOffice(u));
    return tx(c, async (q) => {
      const [o] = await q.query<{ id: string }>('select *, id as client_org_id from client_orgs where id = $1', [id]);
      assertInScope(u, o as { client_org_id: string } | undefined, 'Client');
      const sites = await q.query('select * from sites where client_org_id = $1 order by name', [id]);
      const departments = await q.query('select * from departments where client_org_id = $1 order by name', [id]);
      const contracts = await q.query('select * from contracts where client_org_id = $1 order by end_date desc', [id]);
      let users: unknown[] = [];
      if (isProvider(u) || hasAuthority(u, 'admin')) {
        users = await q.query(
          `select u.id, u.email, u.full_name, u.position_title, u.is_active, u.phone, u.contact_notes, u.portal_retired_at as login_disabled_at, (u.password_hash is not null) as had_login,
                  coalesce((select json_agg(json_build_object('id', a.id, 'kind', a.kind, 'site_id', a.site_id, 'basis', a.basis, 'effective_from', a.effective_from, 'effective_to', a.effective_to, 'revoked_at', a.revoked_at) order by a.created_at)
                            from client_authorities a where a.user_id = u.id), '[]') as authorities
             from users u where u.client_org_id = $1 order by u.full_name`,
          [id],
        );
      }
      const equipment_count = (await q.query<{ n: number }>('select count(*)::int as n from client_equipment where client_org_id = $1', [id]))[0]?.n ?? 0;
      const history = canReadRequests(u)
        ? await q.query(
            `select sr.id, sr.number, sr.status, sr.channel, sr.requester_name, sr.created_at, (select count(*)::int from service_jobs j where j.request_id = sr.id) as jobs
               from service_requests sr where sr.client_org_id = $1 order by sr.created_at desc limit 20`,
            [id],
          )
        : [];
      // Actual counts for the client workspace tabs (only for what the caller may open).
      const [counts] = await q.query<Record<string, number>>(
        `select (select count(*)::int from service_requests r where r.client_org_id = $1) as requests,
                (select count(*)::int from service_requests r where r.client_org_id = $1 and r.status not in ('completed','declined','withdrawn','cancelled')) as open_requests,
                (select count(*)::int from service_jobs j where j.client_org_id = $1) as jobs,
                (select count(*)::int from service_jobs j where j.client_org_id = $1 and j.status not in ('closed','closed_with_exception','cancelled')) as open_jobs,
                (select count(*)::int from service_jobs j where j.client_org_id = $1 and j.status in ('closed','closed_with_exception')) as closed_jobs,
                (select count(*)::int from documents d where d.client_org_id = $1 and d.job_id is not null) as documents,
                (select count(*)::int from quotations qt where qt.client_org_id = $1) as quotations,
                (select count(*)::int from client_equipment e where e.client_org_id = $1 and e.status = 'active') as active_equipment`,
        [id],
      );
      const may = { requests: canReadRequests(u), quotations: canReadQuotations(u), manage: has(u, 'clients.manage'), equipment: has(u, 'equipment.manage'), contracts: has(u, 'contracts.manage') };
      if (!may.requests) delete counts!.requests, delete counts!.open_requests;
      if (!may.quotations) delete counts!.quotations;
      // contacts: named people without a login. "users" kept for older pages.
      return c.json({ org: o, sites, departments, contracts: may.quotations || may.contracts ? contracts : [], users, contacts: users, equipment_count, history, counts, may });
    });
  })
  .patch('/:id', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ name: reqText(200).optional(), address: text(500).optional(), contact_phone: text(50).optional(), is_active: z.boolean().optional(), reason: text(500).default('') }));
    return tx(c, async (q) => {
      const [o] = await q.query<{ id: string }>('select id from client_orgs where id = $1 for update', [id]);
      if (!o) throw notFound('Client');
      if (input.is_active === false && !input.reason) throw invalid('Deactivating a client needs a reason');
      await q.query(
        'update client_orgs set name = coalesce($2, name), address = coalesce($3, address), contact_phone = coalesce($4, contact_phone), is_active = coalesce($5, is_active) where id = $1',
        [id, input.name ?? null, input.address ?? null, input.contact_phone ?? null, input.is_active ?? null],
      );
      await audit(q, u.id, 'client.updated', 'client_org', id, id, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  .post('/:id/sites', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ name: reqText(200), address: text(500).default('') }));
    return tx(c, async (q) => {
      const [row] = await q.query<{ id: string }>('insert into sites (client_org_id, name, address) values ($1,$2,$3) returning id', [id, input.name, input.address]);
      await audit(q, u.id, 'site.created', 'site', row!.id, id, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .post('/:id/departments', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const id = param(c, 'id');
    const input = await body(c, z.object({ site_id: uuid, name: reqText(200) }));
    return tx(c, async (q) => {
      const [site] = await q.query('select 1 from sites where id = $1 and client_org_id = $2', [input.site_id, id]);
      if (!site) throw invalid('The site does not belong to this client');
      const [row] = await q.query<{ id: string }>('insert into departments (client_org_id, site_id, name) values ($1,$2,$3) returning id', [id, input.site_id, input.name]);
      await audit(q, u.id, 'department.created', 'department', row!.id, id, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  /* ---------------------------------------------------------- contacts (no login) */
  .post('/:id/contacts', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        full_name: reqText(200),
        position_title: text(200).default(''),
        email: z.string().trim().toLowerCase().email().max(200).or(z.literal('')).default(''),
        phone: text(50).default(''),
        contact_notes: text(1000).default(''),
        designations: z.array(authoritySchema).max(5).default([]),
      }),
    );
    return tx(c, async (q) => {
      const [org] = await q.query('select 1 from client_orgs where id = $1', [id]);
      if (!org) throw notFound('Client');
      assertInScope(u, { client_org_id: id }, 'Client');
      if (input.email) {
        const [dup] = await q.query('select 1 from users where lower(email) = lower($1)', [input.email]);
        if (dup) throw invalid('Another person already uses this e-mail address', { email: 'In use' });
      }
      await assertSitesOfOrg(q, id, input.designations);
      // A contact is never a login: no password, no invitation, no session.
      const [nu] = await q.query<{ id: string }>(
        `insert into users (email, full_name, position_title, kind, client_org_id, password_hash, must_change_password, phone, contact_notes, created_by, portal_retired_at)
         values (nullif($1,''),$2,$3,'client',$4,null,false,$5,$6,$7,now()) returning id`,
        [input.email, input.full_name, input.position_title, id, input.phone, input.contact_notes, u.id],
      );
      for (const a of input.designations) {
        await q.query(
          `insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, effective_to, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [id, nu!.id, a.kind, a.site_id, a.basis, a.effective_from, a.effective_to, u.id],
        );
      }
      await audit(q, u.id, 'contact.created', 'user', nu!.id, id, { ...input, login: false }, clientIp(c));
      return c.json({ id: nu!.id }, 201);
    });
  })
  .patch('/:id/contacts/:cid', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const id = param(c, 'id');
    const cid = param(c, 'cid');
    const input = await body(c, z.object({ position_title: text(200).optional(), email: z.string().trim().toLowerCase().email().max(200).or(z.literal('')).optional(), phone: text(50).optional(), contact_notes: text(1000).optional(), is_active: z.boolean().optional() }));
    return tx(c, async (q) => {
      const [ct] = await q.query(`select 1 from users where id = $1 and client_org_id = $2 and kind = 'client' for update`, [cid, id]);
      if (!ct) throw notFound('Contact');
      if (input.email) {
        const [dup] = await q.query('select 1 from users where lower(email) = lower($1) and id <> $2', [input.email, cid]);
        if (dup) throw invalid('Another person already uses this e-mail address', { email: 'In use' });
      }
      await q.query(
        `update users set position_title = coalesce($2, position_title), email = case when $3::text is null then email else nullif($3, '') end, phone = coalesce($4, phone),
                contact_notes = coalesce($5, contact_notes), is_active = coalesce($6, is_active), deactivated_at = case when $6 = false then now() else deactivated_at end where id = $1`,
        [cid, input.position_title ?? null, input.email ?? null, input.phone ?? null, input.contact_notes ?? null, input.is_active ?? null],
      );
      await audit(q, u.id, 'contact.updated', 'user', cid, id, input, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /* ---------------------------------------------------------- authorities */
  .post('/:id/authorities', async (c) => {
    const u = me(c);
    requirePerm(u, 'clients.manage');
    const id = param(c, 'id');
    const input = await body(c, authoritySchema.extend({ user_id: uuid }));
    return tx(c, async (q) => {
      const [t] = await q.query('select 1 from users where id = $1 and client_org_id = $2', [input.user_id, id]);
      if (!t) throw invalid('The person does not belong to this client');
      await assertSitesOfOrg(q, id, [input]);
      const [row] = await q.query<{ id: string }>(
        `insert into client_authorities (client_org_id, user_id, kind, site_id, basis, effective_from, effective_to, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [id, input.user_id, input.kind, input.site_id, input.basis, input.effective_from, input.effective_to, u.id],
      );
      await audit(q, u.id, 'authority.granted', 'client_authority', row!.id, id, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  })
  .post('/:id/authorities/:aid/revoke', async (c) => {
    const u = me(c);
    const id = param(c, 'id');
    const aid = param(c, 'aid');
    const { reason } = await body(c, z.object({ reason: reqText(500) }));
    return tx(c, async (q) => {
      const [a] = await q.query<{ id: string; user_id: string }>('select id, user_id from client_authorities where id = $1 and client_org_id = $2 and revoked_at is null for update', [aid, id]);
      if (!a) throw notFound('Authority');
      // The provider, or the client's own designated admin (for their own organization only).
      if (!(isProvider(u) ? u.permissions.includes('clients.manage') : u.client_org_id === id && hasAuthority(u, 'admin'))) throw forbidden();
      if (a.user_id === u.id) throw forbidden('You cannot revoke your own designation');
      await q.query('update client_authorities set revoked_at = now(), revoked_by = $2, revoked_reason = $3 where id = $1', [aid, u.id, reason]);
      await audit(q, u.id, 'authority.revoked', 'client_authority', aid, id, { reason }, clientIp(c));
      return c.json({ ok: true });
    });
  })
  /* ---------------------------------------------------------- contracts */
  .post('/:id/contracts', async (c) => {
    const u = me(c);
    requirePerm(u, 'contracts.manage');
    const id = param(c, 'id');
    const input = await body(
      c,
      z.object({
        ref_no: reqText(100),
        title: reqText(200),
        service_types: z.array(z.enum(['repair', 'pm', 'inspection', 'calibration', 'other'])).min(1),
        site_id: uuid.nullable().default(null),
        start_date: isoDate,
        end_date: isoDate,
        notes: text(2000).default(''),
      }),
    );
    if (input.end_date < input.start_date) throw invalid('End date is before start date');
    return tx(c, async (q) => {
      const [row] = await q.query<{ id: string }>(
        'insert into contracts (client_org_id, ref_no, title, service_types, site_id, start_date, end_date, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id',
        [id, input.ref_no, input.title, input.service_types, input.site_id, input.start_date, input.end_date, input.notes, u.id],
      );
      await audit(q, u.id, 'contract.created', 'contract', row!.id, id, input, clientIp(c));
      return c.json({ id: row!.id }, 201);
    });
  });


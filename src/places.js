'use strict';
// The place on an onsite sale: an exhibition, or (on sales from before 30 Nov 2026) a school or bookstore saved as a customer.
// Visits were removed on 30 Nov 2026; their old rows stay in the visits table and are not shown anywhere.
const { findOrCreateCustomer, phoneKey } = require('./routes/customers');
const { bad, str, oneOf, idParam } = require('./util');
const { getLists } = require('./settings');

/**
 * The saved school or bookstore for a visit: the one picked from the list, the one with this phone number,
 * the one with this name and type, or a new record. Returns its customer id. `t` is a transaction handle.
 */
async function resolveLocation(t, { id, type, name, phone, address, contact_person }) {
  if (id) {
    await t.run('UPDATE customers SET address = COALESCE(address, ?), contact_person = COALESCE(?, contact_person), updated_at = now_iso() WHERE id = ?', [address || null, contact_person || null, id]);
    return id;
  }
  let cid;
  if (phone) cid = (await findOrCreateCustomer(t, { name, phone, address, type, source: 'Visits' })).id;
  else {
    await t.get('SELECT pg_advisory_xact_lock(hashtext(?)) AS locked', ['location:' + type + ':' + name.toLowerCase()]);
    const found = await t.get(`SELECT id FROM customers WHERE type = ? AND lower(name) = lower(?) ORDER BY id LIMIT 1`, [type, name]);
    if (found) cid = found.id;
    else {
      const { n } = await t.get(`SELECT nextval('customer_number_seq') AS n`);
      cid = (await t.get(`INSERT INTO customers (code, name, address, type, source) VALUES (?,?,?,?,'Visits') RETURNING id`, ['C-' + String(n).padStart(5, '0'), name, address || null, type])).id;
    }
  }
  await t.run('UPDATE customers SET address = COALESCE(address, ?), contact_person = COALESCE(?, contact_person) WHERE id = ?', [address || null, contact_person || null, cid]);
  return cid;
}

/** Reads the location part of an onsite entry (an exhibition, or a school or bookstore on a sale entered before 30 Nov 2026). Uses the pool, so call it before the transaction. */
async function readLocation(db, b) {
  let loc = null; const lists = await getLists(db);
  if (b.location_id) {
    loc = await db.get(`SELECT id, name, type, phone, address, contact_person FROM customers WHERE id = ? AND type = ANY(?::text[])`, [idParam(b.location_id), lists.places]);
    if (!loc) throw bad('The chosen location was not found', { field: 'Location' });
  }
  const type = loc ? loc.type : oneOf(b.location_type, lists.location_types, { required: true, name: 'Location type' });
  const name = loc ? loc.name : str(b.location_name, { required: true, name: 'Location name', max: 150 });
  const phone = str(b.customer_phone, { name: 'Contact number', max: 30 }) || (loc && loc.phone) || null;
  if (phone && (phoneKey(phone).length < 7 || phoneKey(phone).length > 15)) throw bad('Contact number must have 7 to 15 digits', { field: 'Contact number' });
  return {
    id: loc ? loc.id : null, type, name, phone,
    address: str(b.address, { name: 'Address', max: 500 }) || (loc && loc.address) || null,
    contact_person: str(b.contact_person, { name: 'Contact person', max: 100 }) || (loc && loc.contact_person) || null,
  };
}

module.exports = { resolveLocation, readLocation };

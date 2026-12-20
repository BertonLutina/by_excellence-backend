/* eslint-disable prettier/prettier */
const BaseModel = require('./BaseModel');
const { executeSQL } = require('../db/db');
const { sanitizeFilters, resolveSortColumn, clampLimit, clampOffset } = require('../utils/sqlQueryGuards');
const { PAYMENT_PRODUCTION } = require('../../constants/paymentMode');

const TABLE = 'payments';
const COLUMNS = [
  'id', 'request_id', 'offer_id', 'type', 'installment_index', 'installment_total',
  'amount', 'commission_rate_percent', 'admin_commission_amount', 'provider_net_amount', 'stripe_fee_amount',
  'status', 'escrow_status', 'auto_release_at', 'paid_date', 'due_date', 'payment_method', 'invoice_url', 'production',
  'created_at', 'updated_date',
];

class Payment extends BaseModel {
  constructor(body = {}) {
    super({}, TABLE, COLUMNS, { autoIncrement: true });
    this.id = body?.id;
    this.request_id = body?.request_id;
    this.offer_id = body?.offer_id;
    this.type = body?.type;
    this.installment_index = body?.installment_index;
    this.installment_total = body?.installment_total;
    this.amount = body?.amount;
    this.commission_rate_percent = body?.commission_rate_percent;
    this.admin_commission_amount = body?.admin_commission_amount;
    this.provider_net_amount = body?.provider_net_amount;
    this.stripe_fee_amount = body?.stripe_fee_amount;
    this.status = body?.status;
    this.escrow_status = body?.escrow_status;
    this.auto_release_at = body?.auto_release_at;
    this.paid_date = body?.paid_date;
    this.due_date = body?.due_date;
    this.payment_method = body?.payment_method;
    this.invoice_url = body?.invoice_url;
    this.production = body?.production;
    this.created_at = body?.created_at;
    this.updated_date = body?.updated_date;
  }

  /** A new payment carries the current mode. Not done in the constructor: updates must not touch it. */
  async create() {
    if (this.production == null) this.production = PAYMENT_PRODUCTION;
    return super.create();
  }

  /** Override: join service_requests when filtering by client_id or provider_id (payments table has neither). */
  async findAll(opts = {}) {
    const { filters = {}, sort = 'created_at', order = 'DESC', limit = 100, offset = 0 } = opts;
    const { client_id, provider_id, ...restFilters } = filters;
    const needsJoin = client_id != null || provider_id != null;
    if (!needsJoin) return super.findAll(opts);

    const cleanRest = sanitizeFilters(restFilters, COLUMNS);
    const conditions = [];
    const values = [];
    if (client_id != null) {
      conditions.push('r.client_id = ?');
      values.push(client_id);
    }
    if (provider_id != null) {
      conditions.push('r.provider_id = ?');
      values.push(provider_id);
    }
    for (const [key, val] of Object.entries(cleanRest)) {
      conditions.push(`p.\`${key}\` = ?`);
      values.push(val);
    }
    const { sortCol, sortDir } = resolveSortColumn(sort, order, COLUMNS);
    const safeLimit = clampLimit(limit);
    const safeOffset = clampOffset(offset);
    const sql = `SELECT p.* FROM \`${TABLE}\` p
      INNER JOIN service_requests r ON p.request_id = r.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY p.\`${sortCol}\` ${sortDir} LIMIT ${safeLimit} OFFSET ${safeOffset}`;
    const result = await executeSQL(sql, values);
    return Array.isArray(result) ? result : [];
  }
}

Payment.findAll = (opts) => new Payment({}).findAll(opts);
Payment.findById = (id) => new Payment({}).findById(id);
Payment.create = (data) => new Payment(data).create();
Payment.update = (id, data) => new Payment({ id, ...data }).update();
Payment.delete = (id) => new Payment({ id }).delete();

module.exports = Payment;

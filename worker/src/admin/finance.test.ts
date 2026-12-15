import { describe, expect, it } from 'vitest';
import type { Env } from '../index';
import {
  type FinanceTransactionInput,
  handleCreateFinanceAccount,
  handleUpdateFinanceAccount,
  validateFinanceTransaction,
} from './finance';

function valid(overrides: Partial<FinanceTransactionInput> = {}): FinanceTransactionInput {
  return {
    transaction_type: 'income',
    occurred_on: '2026-07-28',
    amount: 500,
    title: 'Event payment',
    category_id: 'category-1',
    from_account_id: null,
    to_account_id: 'account-1',
    payment_method: 'upi',
    ...overrides,
  };
}

describe('validateFinanceTransaction', () => {
  it('accepts a complete income', () => {
    expect(validateFinanceTransaction(valid(), true)).toBeNull();
  });

  it('requires a receiving account and category for income', () => {
    expect(validateFinanceTransaction(valid({ to_account_id: null }), true)).toContain('Received-in');
    expect(validateFinanceTransaction(valid({ category_id: null }), true)).toContain('Category');
  });

  it('requires a paying account and category for an expense', () => {
    const expense = valid({
      transaction_type: 'expense',
      from_account_id: null,
      to_account_id: null,
    });
    expect(validateFinanceTransaction(expense, true)).toContain('Paid-from');
    expect(validateFinanceTransaction({ ...expense, from_account_id: 'account-1', category_id: null }, true))
      .toContain('Category');
  });

  it('requires distinct accounts and no category for transfers', () => {
    const transfer = valid({
      transaction_type: 'transfer',
      from_account_id: 'account-1',
      to_account_id: 'account-1',
      category_id: null,
    });
    expect(validateFinanceTransaction(transfer, true)).toContain('different');
    expect(validateFinanceTransaction({
      ...transfer,
      to_account_id: 'account-2',
      category_id: 'category-1',
    }, true)).toContain('do not use');
  });

  it('requires positive amounts with up to two decimal places', () => {
    expect(validateFinanceTransaction(valid({ amount: 0 }), true)).toContain('greater than zero');
    expect(validateFinanceTransaction(valid({ amount: 12.5 }), true)).toBeNull();
    expect(validateFinanceTransaction(valid({ amount: 12.55 }), true)).toBeNull();
    expect(validateFinanceTransaction(valid({ amount: 12.345 }), true)).toContain('two decimal places');
  });

  it('rejects impossible dates and unsupported payment methods', () => {
    expect(validateFinanceTransaction(valid({ occurred_on: '2026-02-31' }), true)).toContain('valid');
    expect(validateFinanceTransaction(valid({ payment_method: 'cheque' as never }), true)).toContain('Payment method');
  });

  it('validates only fields present in a partial update', () => {
    expect(validateFinanceTransaction({ title: 'Updated title' }, false)).toBeNull();
    expect(validateFinanceTransaction({ amount: -1 }, false)).toContain('greater than zero');
  });
});

describe('finance account types', () => {
  const env = {} as Env;

  function accountRequest(body: Record<string, unknown>): Request {
    return new Request('https://api.test/api/admin/finance/accounts', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  it.each(['bank', 'upi', 'cash'])('rejects the retired %s type on create and update', async (type) => {
    const created = await handleCreateFinanceAccount(accountRequest({ name: 'BGC', account_type: type }), env);
    expect(created.status).toBe(400);
    const updated = await handleUpdateFinanceAccount('account-1', accountRequest({ account_type: type }), env);
    expect(updated.status).toBe(400);
  });
});

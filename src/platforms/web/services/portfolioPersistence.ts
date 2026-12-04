import type { LocalAccountUser, UserAccountBackup, UserPortfolioData } from './localAccountStore';
import { importUserAccountBackup, resetDemoAccountData, saveUserPortfolio, serializeUserPortfolioForPersistence } from './localAccountStore';
import { tracePortfolioPersistence } from './portfolioPersistenceTrace';

export type PersistenceStatus = 'saving' | 'saved' | 'error' | 'conflict';
/** Latest revision owns the status; an older completion cannot hide a newer failure. */
export const createPortfolioPersistence = (userId: string, publish: (status: PersistenceStatus) => void, initialRevision?: string | null) => {
  let revision = 0;
  let savedSignature: string | null = null;
  let expectedRevision: string | null | undefined = initialRevision;
  let conflicted = false;
  let tail: Promise<unknown> = Promise.resolve();
  const setRevision = (revision: string | null) => { expectedRevision = revision; conflicted = false; };
  const save = (portfolio: UserPortfolioData) => {
    const current = ++revision;
    let signature = '';
    let captured = portfolio;
    let captureError: unknown;
    try {
      signature = serializeUserPortfolioForPersistence(portfolio);
      captured = JSON.parse(signature);
    } catch (error) { captureError = error; }
    publish('saving');
    tracePortfolioPersistence('autosave:status', { userId, accountId: userId, indexedDbKey: userId, details: { status: 'saving', revision: current } });
    const task = tail.catch(() => undefined).then(async () => {
    if (conflicted) throw new Error('Portfolio save paused after a conflict.');
    try {
      if (captureError) throw captureError;
      expectedRevision = await saveUserPortfolio(userId, captured, expectedRevision);
      if (current === revision) {
        savedSignature = signature;
        publish('saved');
        tracePortfolioPersistence('autosave:status', { userId, accountId: userId, indexedDbKey: userId, details: { status: 'saved', revision: current } });
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AccountSnapshotConflictError') {
        conflicted = true;
        publish('conflict');
      }
      if (current === revision) {
        if (!conflicted) {
          publish('error');
          tracePortfolioPersistence('autosave:status', { userId, accountId: userId, indexedDbKey: userId, details: { status: 'error', revision: current } });
        }
      }
      throw error;
    }
    });
    tail = task;
    return task;
  };
  const restore = (user: LocalAccountUser, backup: UserAccountBackup) => {
    const task = tail.catch(() => undefined).then(async () => {
      if (conflicted) throw new Error('Portfolio save paused after a conflict.');
      try {
        expectedRevision = await importUserAccountBackup(user, backup, expectedRevision ?? null);
      } catch (error) {
        if (error instanceof Error && error.name === 'AccountSnapshotConflictError') {
          conflicted = true;
          publish('conflict');
        }
        throw error;
      }
    });
    tail = task;
    return task;
  };
  const resetDemo = (user: LocalAccountUser, portfolio: UserPortfolioData) => {
    const task = tail.catch(() => undefined).then(async () => {
      if (conflicted) throw new Error('Portfolio save paused after a conflict.');
      try {
        const result = await resetDemoAccountData(user, portfolio, expectedRevision ?? null);
        if (result.reset) expectedRevision = result.revision ?? null;
        return result;
      } catch (error) {
        if (error instanceof Error && error.name === 'AccountSnapshotConflictError') {
          conflicted = true;
          publish('conflict');
        }
        throw error;
      }
    });
    tail = task;
    return task;
  };
  return { save, restore, resetDemo, setRevision, getSavedSignature: () => savedSignature };
};

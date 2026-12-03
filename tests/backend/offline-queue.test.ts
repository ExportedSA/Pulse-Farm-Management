// The app's one offline queue (client/src/lib/outbox.ts, build guide F4): a save made without signal is
// kept with its request id and sent later in order, with the same id on every try, so the server can
// do it once. A save still being saved, or one sent while signed out, waits; one the server refuses
// is flagged for the person.
//
// Runs under Node with a stand-in for the browser's localStorage and connection state (the repo's
// browser test setup needs jsdom, which isn't installed). Files kept with a save use an in-memory
// stand-in for IndexedDB.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { send, sendForm, flushOutbox, retryOutboxItem, discardOutboxItem, outboxFiles, outboxItems, adoptIntoOutbox } from '../../client/src/lib/outbox';
import { sendJobAction, waitingJobStatus, isJobAction } from '../../client/src/lib/job-outbox';
import { saveRecord, waitingRecords } from '../../client/src/lib/records';

const store = new Map<string, string>();
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)); },
  removeItem: (k: string) => { store.delete(k); },
  clear: () => store.clear(),
};

const read = () => JSON.parse(localStorage.getItem('pulse-outbox') ?? '[]');
const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let online = true;
const files = new Map<string, Blob[]>();
outboxFiles.store = {
  put: async (id, blobs) => { files.set(id, blobs); },
  get: async id => files.get(id),
  remove: async id => { files.delete(id); },
};

describe('the offline queue', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', storage);
    localStorage.clear();
    files.clear();
    online = true;
    vi.stubGlobal('navigator', { get onLine() { return online; } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps a save made without signal, and sends it once back online with the same request id', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    online = false;
    const kept = await send('POST', '/api/treatments', { cowId: '12' }, { label: 'Treatment for cow 12' }).catch(e => e);
    expect(kept.queued).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(read()).toMatchObject([{ id: kept.requestId, method: 'POST', url: '/api/treatments', body: { cowId: '12' }, state: 'pending' }]);

    online = true;
    // The connection drops on the way: kept, in order
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await flushOutbox();
    expect(read()).toHaveLength(1);
    // Then it goes
    fetchMock.mockResolvedValueOnce(answer(201, { id: 't1' }));
    await flushOutbox();
    expect(read()).toEqual([]);
    const keys = fetchMock.mock.calls.map(c => (c[1].headers as Record<string, string>)['Idempotency-Key']);
    expect(keys).toEqual([kept.requestId, kept.requestId]);
  });

  it('keeps a save the connection dropped on the way, without losing it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const kept = await send('POST', '/api/compliance/hazards', { title: 'Tomo' }, { label: 'Hazard: Tomo' }).catch(e => e);
    expect(kept.queued).toBe(true);
    expect(read()).toHaveLength(1);
  });

  it('sends in order and waits, without flagging, while a save is still being saved or the person is signed out', async () => {
    online = false;
    await send('POST', '/api/a', {}, { label: 'first' }).catch(() => {});
    await send('POST', '/api/b', {}, { label: 'second' }).catch(() => {});
    online = true;
    const fetchMock = vi.fn().mockResolvedValueOnce(answer(409, { code: 'request_in_progress', error: 'This is still being saved' }));
    vi.stubGlobal('fetch', fetchMock);
    await flushOutbox();
    expect(fetchMock).toHaveBeenCalledTimes(1); // the second waits behind the first
    expect(read().map((i: any) => i.state)).toEqual(['pending', 'pending']);

    fetchMock.mockResolvedValueOnce(answer(401, { error: 'Sign in' }));
    await flushOutbox();
    expect(read()[0]).toMatchObject({ state: 'pending', note: 'Sign in again to send this' });

    fetchMock.mockResolvedValueOnce(answer(201)).mockResolvedValueOnce(answer(201));
    await flushOutbox();
    expect(read()).toEqual([]);
    expect(fetchMock.mock.calls.slice(-2).map(c => c[0])).toEqual(['/api/a', '/api/b']);
  });

  it('flags a save the server refuses, and can try it again', async () => {
    online = false;
    await send('POST', '/api/groups', {}, { label: 'Mob' }).catch(() => {});
    online = true;
    const fetchMock = vi.fn().mockResolvedValueOnce(answer(400, { error: 'Name is required' }));
    vi.stubGlobal('fetch', fetchMock);
    await flushOutbox();
    expect(read()[0]).toMatchObject({ state: 'failed', error: 'Name is required' });

    fetchMock.mockResolvedValueOnce(answer(201));
    retryOutboxItem(read()[0].id);
    await vi.waitFor(() => expect(read()).toEqual([]));
  });

  it('brings farm map jobs queued before every form shared the queue', async () => {
    localStorage.setItem('pulse-application-outbox', JSON.stringify([
      { id: 'old-1', method: 'POST', url: '/api/applications', body: {}, label: 'New job', createdAt: '2026-11-01T00:00:00Z', state: 'pending' },
    ]));
    const fetchMock = vi.fn().mockResolvedValue(answer(201));
    vi.stubGlobal('fetch', fetchMock);
    await flushOutbox();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('pulse-application-outbox')).toBeNull();
    expect(read()).toEqual([]);
  });
  it('keeps a photo taken without signal with its save, and sends it as the same form once back online', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    online = false;
    const photo = new Blob(['TEST photo bytes'], { type: 'image/jpeg' });
    const kept = await sendForm('POST', '/api/photos/attachments/with-photo', { animalId: 'a1', caption: 'Sore foot' },
      [{ field: 'photo', file: photo, name: 'foot.jpg' }], { label: 'Photo' }).catch(e => e);
    expect(kept.queued).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    // The list holds the text; the photo is kept apart, under the same request id
    expect(read()).toMatchObject([{ id: kept.requestId, body: { animalId: 'a1', caption: 'Sore foot' }, files: [{ field: 'photo', name: 'foot.jpg', type: 'image/jpeg' }] }]);
    expect(files.get(kept.requestId)).toHaveLength(1);

    online = true;
    fetchMock.mockResolvedValueOnce(answer(201, { id: 'p1' }));
    await flushOutbox();
    expect(read()).toEqual([]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/photos/attachments/with-photo');
    expect(init.headers['Idempotency-Key']).toBe(kept.requestId);
    expect(init.headers['Content-Type']).toBeUndefined(); // the browser sets it, with the boundary
    const form = init.body as FormData;
    expect(form.get('animalId')).toBe('a1');
    expect(form.get('caption')).toBe('Sore foot');
    const sent = form.get('photo') as File;
    expect(sent.name).toBe('foot.jpg');
    expect(await sent.text()).toBe('TEST photo bytes');
    await vi.waitFor(() => expect(files.size).toBe(0)); // let go once sent
  });

  it('sends a form with files now when there is signal', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(answer(201, { id: 'd1' }));
    vi.stubGlobal('fetch', fetchMock);
    const done = await sendForm('POST', '/api/compliance/documents', { data: '{"title":"Plan"}' },
      [{ field: 'files', file: new Blob(['x'], { type: 'application/pdf' }), name: 'plan.pdf' }], { label: 'Safety document: Plan' });
    expect(done).toEqual({ id: 'd1' });
    expect(read()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it("flags a queued form whose files are gone from the device, and lets the rest send", async () => {
    online = false;
    const a = await sendForm('POST', '/api/x', {}, [{ field: 'files', file: new Blob(['1']) }], { label: 'Lost' }).catch(e => e);
    await send('POST', '/api/y', {}, { label: 'After' }).catch(() => {});
    files.delete(a.requestId); // e.g. the browser cleared its storage
    online = true;
    const fetchMock = vi.fn().mockResolvedValue(answer(201));
    vi.stubGlobal('fetch', fetchMock);
    await flushOutbox();
    expect(read()).toMatchObject([{ id: a.requestId, state: 'failed', error: 'Its photos or files are no longer on this device' }]);
    expect(fetchMock.mock.calls.map(c => c[0])).toEqual(['/api/y']);
  });

  it('lets go of the files of a save that is thrown away', async () => {
    online = false;
    const a = await sendForm('POST', '/api/x', {}, [{ field: 'files', file: new Blob(['1']) }], { label: 'Docket' }).catch(e => e);
    expect(files.has(a.requestId)).toBe(true);
    discardOutboxItem(a.requestId);
    expect(read()).toEqual([]);
    await vi.waitFor(() => expect(files.has(a.requestId)).toBe(false));
  });
  it('puts a save made once back online behind older ones still waiting, so it never arrives first', async () => {
    online = false;
    const treatment = await send('POST', '/api/treatments', { id: 't1' }, { label: 'Treatment for cow 7' }).catch(e => e);
    online = true;
    const order: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { order.push(url); return answer(201, {}); }));
    // The dose for that treatment, given before the queue has sent it
    const dose = await send('POST', '/api/treatments/t1/doses', {}, { label: 'Dose for cow 7' }).catch(e => e);
    expect(dose.queued).toBe(true);
    await vi.waitFor(() => expect(read()).toEqual([]));
    expect(order).toEqual(['/api/treatments', '/api/treatments/t1/doses']);
    expect(treatment.queued).toBe(true);
  });
  it('keeps a job started and finished without signal, finishing with its photos, and shows them meanwhile', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    online = false;
    expect(await sendJobAction({ kind: 'start', jobId: 'j1', title: 'Fix trough' })).toEqual({ queued: true });
    const photo = new File(['TEST photo'], 'trough.jpg', { type: 'image/jpeg' });
    expect(await sendJobAction({ kind: 'complete', jobId: 'j1', title: 'Fix trough', note: 'Done', latitude: -38.1, longitude: 175.2 }, [photo]))
      .toEqual({ queued: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(read().map((i: any) => i.label)).toEqual(['Start job: Fix trough', 'Finish job: Fix trough']);
    expect(waitingJobStatus(outboxItems()).get('j1')).toBe('completed');
    expect(outboxItems().every(isJobAction)).toBe(true);

    online = true;
    fetchMock.mockResolvedValueOnce(answer(200, { id: 'j1', status: 'in-progress' })).mockResolvedValueOnce(answer(200, { id: 'j1', status: 'completed' }));
    await flushOutbox();
    expect(read()).toEqual([]);
    expect(fetchMock.mock.calls.map(c => `${c[1].method} ${c[0]}`)).toEqual(['PATCH /api/jobs/j1', 'POST /api/jobs/j1/complete']);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ status: 'in-progress' });
    const form = fetchMock.mock.calls[1][1].body as FormData;
    expect(form.get('note')).toBe('Done');
    expect(form.get('latitude')).toBe('-38.1');
    expect((form.get('photos') as File).name).toBe('trough.jpg');
    expect(files.size).toBe(0);
  });

  it('shows a job finish the server refuses in its own words, without keeping it', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(400, { error: 'Validation failed', details: [{ message: 'Tick the required checklist items first' }] })));
    const e = await sendJobAction({ kind: 'complete', jobId: 'j2' }).catch(err => err);
    expect(e.message).toBe('Tick the required checklist items first');
    expect(read()).toEqual([]);
  });

  it('keeps a record made without signal, with its files, and sends it with its clientId as the request id', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    online = false;
    const draft = { type: 'note', title: 'TEST gate left open', occurredAt: '2026-11-30T20:00:00.000Z', details: {} } as any;
    const file = new File(['TEST'], 'gate.jpg', { type: 'image/jpeg' });
    expect(await saveRecord(draft, [file])).toBe('queued');
    const [w] = waitingRecords(outboxItems());
    expect(w).toMatchObject({ draft: { title: 'TEST gate left open' }, fileCount: 1, state: 'pending' });

    online = true;
    fetchMock.mockResolvedValueOnce(answer(201, { id: 'r1' }));
    await flushOutbox();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/records');
    expect(init.headers['Idempotency-Key']).toBe(w.id);
    const form = init.body as FormData;
    expect(JSON.parse(form.get('data') as string)).toMatchObject({ title: 'TEST gate left open', clientId: w.id });
    expect((form.get('files') as File).name).toBe('gate.jpg');
    expect(waitingRecords(outboxItems())).toEqual([]);
  });

  it('takes in saves from the older queues ahead of newer ones, with their files and ids, and only once', async () => {
    online = false;
    await send('POST', '/api/newer', {}, { label: 'newer' }).catch(() => {});
    const blob = new Blob(['TEST photo']);
    const old = [
      { id: 'old-2', method: 'POST', url: '/api/jobs/j9/complete', body: { note: 'x' }, label: 'Finish job', createdAt: '2026-11-02T00:00:00.000Z',
        files: [{ field: 'photos', name: 'a.jpg', type: 'image/jpeg', blob }] },
      { id: 'old-1', method: 'PATCH', url: '/api/jobs/j9', body: { status: 'in-progress' }, label: 'Start job', createdAt: '2026-11-01T00:00:00.000Z' },
    ];
    expect((await adoptIntoOutbox(old)).map(s => s.id)).toEqual(['old-1', 'old-2']);
    expect(read().map((i: any) => i.id).slice(0, 2)).toEqual(['old-1', 'old-2']);
    expect(read()[2].label).toBe('newer');
    expect(read()[1].files).toEqual([{ field: 'photos', name: 'a.jpg', type: 'image/jpeg' }]);
    expect(files.get('old-2')).toEqual([blob]);
    // Again (the old store couldn't be cleared last time): nothing doubles up
    await adoptIntoOutbox(old);
    expect(read()).toHaveLength(3);
  });
});

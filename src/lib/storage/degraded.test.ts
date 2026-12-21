import { afterAll, describe, expect, it, vi } from 'vitest'

// Simulate a real IndexedDB that fails mid-session.
const db = new Map<string, unknown>()
let failReads = false
vi.mock('idb-keyval', () => ({
  createStore: () => ({}),
  get: async (k: string) => {
    if (failReads) throw new Error('read failed')
    return db.get(k)
  },
  set: async (k: string, v: unknown) => void db.set(k, v),
  del: async (k: string) => void db.delete(k),
}))

const g = globalThis as { indexedDB?: unknown }
const orig = g.indexedDB
g.indexedDB = {}
afterAll(() => {
  g.indexedDB = orig
})

describe('storage when IndexedDB fails mid-session', () => {
  it('refuses delete/clear instead of falsely succeeding', async () => {
    const { saveImage, deleteImage, clearImages } = await import('./index')
    const rec = await saveImage(new Blob(['a'], { type: 'image/png' }), 'a.png')
    failReads = true
    await expect(deleteImage(rec.id)).rejects.toThrow(/storage/i)
    await expect(clearImages()).rejects.toThrow(/storage/i)
    expect((db.get('cw:images:v1') as unknown[]).length).toBe(1)
  })
})

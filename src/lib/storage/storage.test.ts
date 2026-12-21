import { beforeEach, describe, expect, it } from 'vitest'
import { _resetMemoryStorageForTests, clearImages, deleteImage, listImages, saveImage } from './index'

describe('storage (memory fallback)', () => {
  beforeEach(() => _resetMemoryStorageForTests())

  it('keeps every image when saves run concurrently', async () => {
    const blobs = Array.from({ length: 5 }, (_, i) => new Blob([String(i)], { type: 'image/png' }))
    await Promise.all(blobs.map((b, i) => saveImage(b, `img-${i}.png`)))
    expect(await listImages()).toHaveLength(5)
  })

  it('deletes and clears', async () => {
    const a = await saveImage(new Blob(['a'], { type: 'image/png' }), 'a.png')
    await saveImage(new Blob(['b'], { type: 'image/png' }), 'b.png')
    await deleteImage(a.id)
    expect((await listImages()).map((i) => i.name)).toEqual(['b.png'])
    await clearImages()
    expect(await listImages()).toHaveLength(0)
  })
})

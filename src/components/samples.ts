import type { Picture } from '../lib/types'

export interface Sample {
  id: string
  name: string
  url: string
  /** Simplified, bolder drawing that reads at tile size. */
  tile: string
}

const sample = (file: string, name: string, tile = `tiles/${file}`): Sample => ({
  id: `sample:${file}`,
  name,
  url: `/samples/${file}.svg`,
  tile: `/samples/${tile}.svg`,
})

/** Bundled pictures. The first one opens on a first visit. */
export const SAMPLES: Sample[] = [
  sample('swallow', 'Hummingbird', 'swallow'),
  sample('great-wave', 'Great Wave'),
  sample('mona-lisa', 'Mona Lisa'),
  sample('taj-mahal', 'Taj Mahal'),
  sample('eiffel-tower', 'Eiffel Tower'),
  sample('nataraja', 'Nataraja'),
]

export const isSample = (id: string): boolean => SAMPLES.some((s) => s.id === id)

const loaded = new Map<string, Picture>()

/** Fetch a sample once. It is never stored with the user's pictures. */
export async function loadSample(sample: Sample): Promise<Picture> {
  const known = loaded.get(sample.id)
  if (known) return known
  const res = await fetch(sample.url)
  if (!res.ok) throw new Error(`Sample ${sample.id}: HTTP ${res.status}`)
  const picture = { id: sample.id, name: sample.name, blob: await res.blob() }
  loaded.set(sample.id, picture)
  return picture
}

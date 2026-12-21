export interface SampleArtwork {
  id: string
  name: string
  filename: string
  url: string
  subtitle: string
}

export const SAMPLE_ARTWORKS: SampleArtwork[] = [
  {
    id: 'lotus',
    name: 'Lotus',
    filename: 'lotus.svg',
    url: '/samples/lotus.svg',
    subtitle: 'Botanical linework',
  },
  {
    id: 'swallow',
    name: 'Swallow',
    filename: 'swallow.svg',
    url: '/samples/swallow.svg',
    subtitle: 'Continuous silhouette',
  },
  {
    id: 'astrolabe',
    name: 'Astrolabe',
    filename: 'astrolabe.svg',
    url: '/samples/astrolabe.svg',
    subtitle: 'Orbital geometry',
  },
]

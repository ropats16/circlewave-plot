import type { AppSettings, StoredImage } from '../types'

/** OWNER: UI issue. IndexedDB only; images never leave the browser. */
export async function saveImage(_file: File): Promise<StoredImage> {
  throw new Error('storage: not implemented')
}
export async function listImages(): Promise<StoredImage[]> {
  return []
}
export async function deleteImage(_id: string): Promise<void> {}
export async function loadSettings(): Promise<AppSettings | null> {
  return null
}
export async function saveSettings(_s: AppSettings): Promise<void> {}

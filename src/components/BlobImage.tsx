import { useEffect, useRef, type ImgHTMLAttributes } from 'react'

interface BlobImageProps extends Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  blob: Blob | null
}

/**
 * Renders a browser Blob in an <img> by synchronizing `src` with an Object URL
 * inside useEffect (StrictMode-safe and avoids cascading setState renders).
 */
export function BlobImage({ blob, alt = '', ...rest }: BlobImageProps) {
  const imgRef = useRef<HTMLImageElement | null>(null)

  useEffect(() => {
    const img = imgRef.current
    if (!img) return
    if (!blob) {
      img.removeAttribute('src')
      return
    }
    const url = URL.createObjectURL(blob)
    img.src = url
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [blob])

  return <img ref={imgRef} alt={alt} {...rest} />
}

import type { ImgHTMLAttributes } from 'react';
import Zoom from 'react-medium-image-zoom';
import { LoadingImage } from '@/components/ui/loading-image';
import { useImageTargetExistence } from './image-target-existence';

export interface ImageProps {
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  title?: string;
  loading?: 'eager' | 'lazy';
  srcset?: string;
  sizes?: string;
  decoding?: 'sync' | 'async' | 'auto';
  fetchpriority?: 'high' | 'low' | 'auto';
  crossorigin?: '' | 'anonymous' | 'use-credentials';
  referrerpolicy?: ImgHTMLAttributes<HTMLImageElement>['referrerPolicy'];
}

function resolveLoading(loading: 'eager' | 'lazy' | undefined): 'eager' | 'lazy' {
  return loading ?? 'lazy';
}

function coerceDimension(value: number | string | undefined): number | string | undefined {
  if (typeof value !== 'string') return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : value;
}

export function BareImg(props: ImageProps) {
  const targetExistence = useImageTargetExistence(props.src);
  return (
    <LoadingImage
      src={props.src}
      alt={props.alt ?? ''}
      width={coerceDimension(props.width)}
      height={coerceDimension(props.height)}
      title={props.title}
      loading={resolveLoading(props.loading)}
      srcSet={props.srcset}
      sizes={props.sizes}
      decoding={props.decoding}
      fetchPriority={props.fetchpriority}
      crossOrigin={props.crossorigin}
      referrerPolicy={props.referrerpolicy}
      targetExistence={targetExistence}
    />
  );
}

export function Image(props: ImageProps) {
  const zoomable = (
    <Zoom wrapElement="span" zoomMargin={20} zoomImg={{ sizes: undefined }}>
      <BareImg {...props} />
    </Zoom>
  );
  const caption = props.title?.trim();
  if (!caption) return zoomable;
  return (
    <span className="gq-image-figure inline-flex max-w-full flex-col items-center">
      {zoomable}
      <span className="gq-image-caption mt-1 text-center text-muted-foreground text-sm">
        {caption}
      </span>
    </span>
  );
}

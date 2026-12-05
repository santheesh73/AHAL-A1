import { slug } from './util';

export function url(title: string) {
  return `/p/${slug(title)}`;
}

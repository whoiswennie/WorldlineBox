import unreachedVideo from '../../../assets/backgrounds/whale-fantasy-loop.mp4?url';
import unreachedPoster from '../../../assets/backgrounds/whale-fantasy-poster.jpg?url';
import inkVideo from '../../../assets/backgrounds/shuimo-danqing-loop.mp4?url';
import inkPoster from '../../../assets/backgrounds/shuimo-danqing-poster.jpg?url';

export interface WallpaperClip {
  readonly src: string;
  /** Original theme's playback gain. Omit for silent wallpapers. */
  readonly volume?: number;
}

/** Bundled local media, in playback order. */
export const DSH_BACKGROUND_MEDIA = {
  'whale-fantasy': { clips: [{ src: unreachedVideo }], poster: unreachedPoster },
  'shuimo-danqing': { clips: [{ src: inkVideo }], poster: inkPoster },
} as const;

export function isAnimatedTheme(id: string): id is keyof typeof DSH_BACKGROUND_MEDIA {
  return Object.hasOwn(DSH_BACKGROUND_MEDIA, id);
}

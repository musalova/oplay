import { describe, expect, it, vi } from 'vitest';
import type { TrackRef } from '../src/shared/types';
import { healCandidateList } from '../src/renderer/src/direct';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  CapacitorHttp: { request: vi.fn() },
  registerPlugin: () => ({ addListener: () => ({ remove: () => {} }) }),
}));

const tr = (videoId: string, title: string, artist: string, source: TrackRef['source'] = 'ytmusic'): TrackRef => ({
  videoId, title, artist, source,
});

describe('candidati di auto-riparazione stream', () => {
  it('mette i video normali davanti ai song-id Topic e filtra per pertinenza', () => {
    const music = [
      tr('topic1', 'Never Gonna Give You Up', 'Rick Astley'),
      tr('cover1', 'Never Gonna Give You Up', 'Orchestra Sconosciuta'),
    ];
    const generic = [
      tr('dQw4w9WgXcQ', 'Never Gonna Give You Up', 'Rick Astley', 'youtube'),
      tr('live1', 'Never Gonna Give You Up (Live)', 'Rick Astley', 'youtube'),
      tr('noise', 'Documentario su Rick Astley', 'BBC', 'youtube'),
    ];
    const out = healCandidateList(music, generic, 'Rick Astley', 'Never Gonna Give You Up', 'originale');
    expect(out[0]?.videoId).toBe('dQw4w9WgXcQ');
    expect(out.map((x) => x.videoId)).not.toContain('noise');
    expect(out.map((x) => x.videoId)).toContain('topic1');
  });

  it('esclude il videoId morto e deduplica mantenendo il video generico prima', () => {
    const same1 = tr('same1', 'Song', 'Artist');
    const same2 = tr('same1', 'Song', 'Artist', 'youtube');
    const out = healCandidateList([same1], [same2, tr('dead', 'Song', 'Artist', 'youtube')], 'Artist', 'Song', 'dead');
    expect(out).toHaveLength(1);
    expect(out[0]?.source).toBe('youtube');
  });
});

package main

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/guohuiyuan/music-lib/kugou"
	"github.com/guohuiyuan/music-lib/netease"
	"github.com/guohuiyuan/music-lib/qq"
	"github.com/guohuiyuan/music-lib/soda"
)

// 歌词来自 music-lib 各平台 GetLyrics，返回「增强型 LRC」：
// 每行以 [mm:ss.xx] 开头，行内每个字/词用时间戳分段（如 [00:12.34]你[00:12.80]好）。
// 各平台能力：
//   - netease: YRC（逐字）优先，否则 LRC（逐行）
//   - qq:      QRC 解密（逐字）
//   - kugou:   KRC 解密（逐字），下载的是 LRC 时为逐行
//   - soda:    SEO 接口（逐字/逐行视曲目而定）
//
// 歌词按「平台内歌曲 id」精确获取（不是按歌名搜索），因此歌曲与歌词天然一一对应；
// 时间轴属于该曲目官方歌词，随逐字/逐行粒度不同精度不同（前端据此标注是否逐字）。

type lyricCacheEntry struct {
	lyric string
	at    time.Time
}

const lyricCacheTTL = 6 * time.Hour

var (
	lyricCacheMu sync.Mutex
	lyricCache   = map[string]lyricCacheEntry{}
)

func (s *musicServer) fetchLyric(source, id, playID, name, artist, album string, duration int) (string, error) {
	if !isStreamPlatform(source) {
		return "", fmt.Errorf("unsupported source: %s", source)
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return "", errors.New("song id is empty")
	}

	key := source + "|" + id
	lyricCacheMu.Lock()
	if e, ok := lyricCache[key]; ok && time.Since(e.at) < lyricCacheTTL {
		lyricCacheMu.Unlock()
		return e.lyric, nil
	}
	lyricCacheMu.Unlock()

	song := buildSong(source, id, playID, name, artist)
	song.Album = album
	if duration > 0 {
		song.Duration = duration
	}
	cookie := s.accounts.cookie(source)

	var lyric string
	var err error
	switch source {
	case "netease":
		lyric, err = netease.New(cookie).GetLyrics(song)
	case "qq":
		lyric, err = qq.New(cookie).GetLyrics(song)
	case "kugou":
		lyric, err = kugou.New(cookie).GetLyrics(song)
	case "soda":
		lyric, err = soda.New(cookie).GetLyrics(song)
	default:
		return "", fmt.Errorf("unsupported source: %s", source)
	}
	if err != nil {
		return "", err
	}
	lyric = strings.TrimSpace(lyric)
	if lyric == "" {
		return "", errors.New("lyric not found")
	}

	lyricCacheMu.Lock()
	lyricCache[key] = lyricCacheEntry{lyric: lyric, at: time.Now()}
	if len(lyricCache) > 300 {
		// 简单淘汰：清掉最早一半（歌词体积较大，避免常驻内存过多）
		for k := range lyricCache {
			delete(lyricCache, k)
			if len(lyricCache) <= 150 {
				break
			}
		}
	}
	lyricCacheMu.Unlock()
	return lyric, nil
}

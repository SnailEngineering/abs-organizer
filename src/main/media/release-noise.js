// The parts of a scene release name that describe the *file* rather than the
// work: resolution, source, codec, audio format, release group, site tags.
//
// Films and episodes arrive damaged the same way — "The.Matrix.1999.2160p.UHD"
// and "The.Bear.S01E01.1080p.WEB-DL" are the same convention — so the list
// lives in one place. A type strips it after taking out whatever identifies
// the work: a year for a film, a season and episode for a television one.

// Everything that describes the file rather than what is in it. Order does not
// matter; each is removed wherever it appears.
const NOISE = [
  /\b\d{3,4}[pi]\b/i,                                    // 720p, 1080i
  /\b(?:4k|8k|uhd|fhd|hd|sd)\b/i,
  /\b(?:blu-?ray|b[dr]-?rip|bd-?remux|remux|web-?dl|web-?rip|web|hd-?tv|hd-?rip|dvd-?rip|dvd-?scr|dvd|screener|telesync|cam|r5)\b/i,
  // The separator between "h" and "264" may already have become a space by the
  // time this runs, since a dotted scene name is unseparated first.
  /\b(?:[xh][\s._-]?26[45]|hevc|avc|xvid|divx|mpeg[\s._-]?[24])\b/i,
  /\b(?:10-?bit|8-?bit|hdr10\+?|hdr|dolby\s*vision|dv|sdr)\b/i,
  /\b(?:aac|ac-?3|e-?ac-?3|dts(?:-?hd)?(?:-?ma)?|true-?hd|atmos|opus|flac|mp3)\b/i,
  /\b(?:dd\+?|ddp?)\s*[257][\.\s]\d\b/i,
  /\b[257][\.\s][01]\b/,                                  // bare 5.1 / 7.1 / 2.0
  /\b(?:proper|repack|internal|limited|multi|dual[\s-]?audio|subbed|dubbed|hardsub|retail)\b/i,
  /\b(?:amzn|nf|dsnp|hmax|atvp|hulu|pcok|stan|crav|iP)\b/,  // the service it came from
  /\b(?:yts(?:\.(?:mx|ag|lt))?|yify|rarbg|ettv|eztv|fgt|evo|sparks|amiable|geckos|ntb|cmrg|ntg|flux|successfulcrab)\b/i,
]

const VIDEO_EXTENSION_RE = /\.(mkv|mp4|avi|m4v|mov|wmv|flv|webm|mpg|mpeg|m2ts|ts|iso|divx|vob)$/i

// Scene names use dots or underscores where a title has spaces. Converting
// unconditionally would take "S.W.A.T." apart, so it happens only when the
// separators clearly outnumber the spaces.
function unseparate(s) {
  const spaces = (s.match(/ /g) ?? []).length
  const dots = (s.match(/\./g) ?? []).length
  const unders = (s.match(/_/g) ?? []).length
  let out = unders > 0 ? s.replace(/_/g, ' ') : s
  if (dots > spaces) out = out.replace(/\./g, ' ')
  return out.replace(/\s+/g, ' ').trim()
}

function stripNoise(s) {
  let out = s
  for (const re of NOISE) {
    out = out.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), ' ')
  }
  return out
}

// Tidy what is left once things have been cut out of the middle of a name.
function tidy(s) {
  return String(s ?? '')
    .replace(/[([{]\s*[)\]}]/g, ' ')      // brackets left empty by what was removed
    .replace(/\s+/g, ' ')
    .replace(/^[\s.\-_,:;]+/, '')
    .replace(/[\s.\-_,:;]+$/, '')
    .trim()
}

module.exports = { NOISE, VIDEO_EXTENSION_RE, unseparate, stripNoise, tidy }

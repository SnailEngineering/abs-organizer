const { compact } = require('../../match')

// What is wrong with an episode file's name and place.

function computeIssues(item, metadata, diff = null) {
  const issues = []
  const has = code => issues.some(i => i.code === code)

  switch (item.classification) {
    case 'unnumbered':
      issues.push({ code: 'unnumbered', label: "Can't tell which episode this is", severity: 'warning' })
      break
    case 'multi_episode':
      issues.push({
        code: 'multi_episode',
        label: `${item.episodes.length} episodes in one file`,
        severity: 'info',
      })
      break
    case 'special':
      issues.push({ code: 'special', label: 'Special', severity: 'info' })
      break
    case 'season_folder':
      issues.push({ code: 'season_folder', label: `Season folder is "${item.seasonFolder}"`, severity: 'warning' })
      break
    case 'no_season_folder':
      issues.push({ code: 'no_season_folder', label: 'Not in a season folder', severity: 'warning' })
      break
  }

  if (metadata) {
    // The show folder disagreeing with the provider is the one that moves every
    // episode of the series, so it is worth saying plainly.
    if (item.show && metadata.showName && compact(item.show) !== compact(metadata.showName)) {
      issues.push({
        code: 'wrong_show',
        label: `Show folder should be "${metadata.showName}"`,
        severity: 'warning',
      })
    }
    if (!metadata.title) {
      issues.push({ code: 'no_episode_title', label: 'The provider has no title for this episode', severity: 'info' })
    }
  }

  if (diff) {
    if (diff.seasonNumber && !has('season_folder') && !has('no_season_folder')) {
      issues.push({ code: 'wrong_season', label: 'Wrong season number', severity: 'warning' })
    }
    if (diff.episodeNumber && !has('multi_episode')) {
      issues.push({ code: 'wrong_episode', label: 'Wrong episode number', severity: 'warning' })
    }
    // The file is named something else and no parsed part says why — a scene
    // release, or a bare "S01E03.mkv" with no title on it at all.
    if (diff.name && !has('unnumbered')) {
      issues.push({ code: 'file_name', label: 'File is not named for its episode', severity: 'warning' })
    }
  }

  return issues
}

module.exports = { computeIssues }

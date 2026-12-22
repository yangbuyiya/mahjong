// One immutable deadline per winning step. The room owns the only timer.
export function createWinWindow(round, step, now, duration = 2000) {
  const endsAt = now + duration
  return {
    endsAt,
    remaining: at => Math.max(0, endsAt - at),
    matches: (currentRound, game) => currentRound === round && game?.step === step && game.phase === 'win',
  }
}

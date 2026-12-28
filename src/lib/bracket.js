/**
 * Automatic fixture generation, league standings (3 pts win / 1 draw / 0 loss),
 * and knockout bracket progression.
 */

export function generateLeagueFixtures(players, submissionDeadline = null) {
  if (!Array.isArray(players) || players.length < 2) {
    throw new Error('At least 2 players are required to generate league fixtures.');
  }

  const list = [...players];
  const hasBye = list.length % 2 !== 0;
  if (hasBye) {
    list.push(null);
  }

  const numRounds = list.length - 1;
  const half = list.length / 2;
  const fixtures = [];
  let orderCounter = 1;

  for (let round = 1; round <= numRounds; round += 1) {
    for (let i = 0; i < half; i += 1) {
      const pA = list[i];
      const pB = list[list.length - 1 - i];
      if (pA && pB) {
        fixtures.push({
          round_number: round,
          match_order: orderCounter,
          player_a_id: pA,
          player_b_id: pB,
          status: 'scheduled',
          submission_deadline: submissionDeadline,
        });
        orderCounter += 1;
      }
    }

    // Rotate elements after index 0
    const fixed = list[0];
    const rest = list.slice(1);
    const last = rest.pop();
    rest.unshift(last);
    list.splice(0, list.length, fixed, ...rest);
  }

  return fixtures;
}

export function generateKnockoutBracket(players, submissionDeadline = null) {
  if (!Array.isArray(players) || players.length < 2) {
    throw new Error('At least 2 players are required for a bracket.');
  }

  // Next power of two >= players.length
  let bracketSize = 2;
  while (bracketSize < players.length) {
    bracketSize *= 2;
  }

  const seeded = [...players];
  while (seeded.length < bracketSize) {
    seeded.push(null); // Bye slot
  }

  const totalRounds = Math.log2(bracketSize);
  const fixtures = [];

  for (let round = 1; round <= totalRounds; round += 1) {
    const matchesInRound = bracketSize / 2 ** round;
    for (let m = 1; m <= matchesInRound; m += 1) {
      if (round === 1) {
        const pA = seeded[(m - 1) * 2];
        const pB = seeded[(m - 1) * 2 + 1];
        const isSingleByeA = pA && !pB;
        const isSingleByeB = !pA && pB;

        fixtures.push({
          round_number: 1,
          match_order: m,
          player_a_id: pA,
          player_b_id: pB,
          winner_id: isSingleByeA ? pA : isSingleByeB ? pB : null,
          status: isSingleByeA || isSingleByeB ? 'completed' : 'scheduled',
          submission_deadline: submissionDeadline,
        });
      } else {
        fixtures.push({
          round_number: round,
          match_order: m,
          player_a_id: null,
          player_b_id: null,
          winner_id: null,
          status: 'scheduled',
          submission_deadline: submissionDeadline,
        });
      }
    }
  }

  return { bracketSize, totalRounds, fixtures };
}

export function computeLeagueStandings(playerIds, completedMatches) {
  const table = new Map();

  for (const id of playerIds) {
    table.set(id, {
      user_id: id,
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      score_for: 0,
      score_against: 0,
      score_diff: 0,
    });
  }

  for (const match of completedMatches) {
    if (!['completed', 'draw'].includes(match.status)) continue;
    const rowA = table.get(match.player_a_id);
    const rowB = table.get(match.player_b_id);
    if (!rowA || !rowB) continue;

    const sA = Number(match.score_a ?? 0);
    const sB = Number(match.score_b ?? 0);

    rowA.played += 1;
    rowB.played += 1;
    rowA.score_for += sA;
    rowA.score_against += sB;
    rowB.score_for += sB;
    rowB.score_against += sA;

    if (match.status === 'draw' || match.winner_id === null) {
      rowA.draws += 1;
      rowB.draws += 1;
      rowA.points += 1;
      rowB.points += 1;
    } else if (match.winner_id === match.player_a_id) {
      rowA.wins += 1;
      rowB.losses += 1;
      rowA.points += 3;
    } else if (match.winner_id === match.player_b_id) {
      rowB.wins += 1;
      rowA.losses += 1;
      rowB.points += 3;
    }
  }

  const standings = Array.from(table.values()).map((row) => ({
    ...row,
    score_diff: row.score_for - row.score_against,
  }));

  standings.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.score_diff !== a.score_diff) return b.score_diff - a.score_diff;
    return b.score_for - a.score_for;
  });

  return standings.map((row, idx) => ({
    ...row,
    rank: idx + 1,
  }));
}

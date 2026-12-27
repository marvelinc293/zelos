-- database/seed_games.sql — 40-Game Catalog Seed (PostgreSQL)

INSERT INTO games (
  slug,
  name,
  category,
  required_player_id_label,
  default_match_format,
  verification_instructions,
  is_active
) VALUES
  -- 1. Football & Sports (8 games)
  ('efootball', 'eFootball', 'Football & Sports', 'eFootball ID / Username', '1v1 / Co-op Match', 'Upload the final match result screen showing both teams, final scoreline, and full-time status.', TRUE),
  ('ea-sports-fc', 'EA Sports FC', 'Football & Sports', 'EA ID / Gamertag', '1v1 / Clubs Match', 'Upload the post-match scoreline and match summary screen showing full-time result and player tags.', TRUE),
  ('dream-league-soccer', 'Dream League Soccer', 'Football & Sports', 'DLS Manager Name / ID', '1v1 Exhibition', 'Upload the final full-time result screen displaying both club names and final goals.', TRUE),
  ('nba-2k', 'NBA 2K', 'Football & Sports', '2K Account / Gamertag', '1v1 / Blacktop / Team', 'Upload the final box score or end-of-game summary showing final points and team/player names.', TRUE),
  ('rocket-league', 'Rocket League', 'Football & Sports', 'Epic Games ID / Platform Tag', '1v1 / 2v2 / 3v3 Series', 'Upload the post-match scoreboard showing final goals and match completion.', TRUE),
  ('mlb-the-show', 'MLB The Show', 'Football & Sports', 'Online ID', '1v1 Ranked / Custom', 'Upload the final linescore screen showing final innings and total runs for both sides.', TRUE),
  ('madden-nfl', 'Madden NFL', 'Football & Sports', 'EA ID / Gamertag', '1v1 Head-to-Head', 'Upload the end-of-game summary screen showing final score and completed game state.', TRUE),
  ('tennis-clash', 'Tennis Clash', 'Football & Sports', 'Player Name / ID', '1v1 Set Match', 'Upload the final match result screen showing set/point score and match winner.', TRUE),

  -- 2. Battle Royale & Shooters (8 games)
  ('pubg-mobile', 'PUBG Mobile', 'Battle Royale & Shooters', 'Character ID & IGN', 'Squad / Duo / Solo Placement', 'Upload the end-of-match placement and elimination summary showing player IGN and final rank.', TRUE),
  ('call-of-duty-mobile', 'Call of Duty: Mobile', 'Battle Royale & Shooters', 'Player UID / IGN', '5v5 MP / BR Lobby', 'Upload the post-match scoreboard or BR placement screen showing final score/rank and IGN.', TRUE),
  ('free-fire', 'Free Fire', 'Battle Royale & Shooters', 'Free Fire UID & Nickname', 'BR / Clash Squad', 'Upload the final match result or Clash Squad scoreboard showing nickname and outcome.', TRUE),
  ('valorant', 'Valorant', 'Battle Royale & Shooters', 'Riot ID (#Tag)', '5v5 Custom / Match', 'Upload the post-match scoreboard showing round scoreline, Riot IDs, and victory/defeat.', TRUE),
  ('apex-legends', 'Apex Legends', 'Battle Royale & Shooters', 'EA ID / Platform Tag', 'Squad / Custom Lobby', 'Upload the match summary screen showing squad placement, kills/damage, and player tag.', TRUE),
  ('fortnite', 'Fortnite', 'Battle Royale & Shooters', 'Epic Display Name', 'Custom / Duo / Squad', 'Upload the end-of-match placement screen showing Epic Display Name and final rank.', TRUE),
  ('counter-strike-2', 'Counter-Strike 2', 'Battle Royale & Shooters', 'Steam ID / Display Name', '5v5 Match', 'Upload the end-of-match scoreboard showing final rounds won and player names.', TRUE),
  ('overwatch-2', 'Overwatch 2', 'Battle Royale & Shooters', 'BattleTag', '5v5 Custom / Match', 'Upload the match victory/defeat summary or scoreboard showing BattleTag and final score.', TRUE),

  -- 3. MOBA & Strategy (8 games)
  ('mobile-legends', 'Mobile Legends: Bang Bang', 'MOBA & Strategy', 'Game ID (Server ID)', '5v5 Custom Draft', 'Upload the post-match Victory/Defeat scoreboard showing player IGNs and match stats.', TRUE),
  ('league-of-legends', 'League of Legends', 'MOBA & Strategy', 'Riot ID (#Tag)', '5v5 Summoner Rift / ARAM', 'Upload the post-match scoreboard showing Riot IDs, game duration, and outcome.', TRUE),
  ('wild-rift', 'League of Legends: Wild Rift', 'MOBA & Strategy', 'Riot ID (#Tag)', '5v5 Custom Match', 'Upload the post-match scoreboard showing Riot IDs, team scores, and final result.', TRUE),
  ('dota-2', 'Dota 2', 'MOBA & Strategy', 'Steam ID / Player Name', '5v5 Lobby Match', 'Upload the post-match scoreboard showing player names, scoreline, and Radiant/Dire outcome.', TRUE),
  ('honor-of-kings', 'Honor of Kings', 'MOBA & Strategy', 'Player UID / Name', '5v5 Match', 'Upload the end-of-match result screen showing player name/UID and match outcome.', TRUE),
  ('clash-royale', 'Clash Royale', 'MOBA & Strategy', 'Player Tag (#XXXX)', '1v1 Best-of-3 Crowns', 'Upload the battle log or post-match screen showing crowns, player tags, and winner.', TRUE),
  ('brawl-stars', 'Brawl Stars', 'MOBA & Strategy', 'Player Tag (#XXXX)', '3v3 / Showdown', 'Upload the end-of-match screen showing player tag/name and match result.', TRUE),
  ('teamfight-tactics', 'Teamfight Tactics', 'MOBA & Strategy', 'Riot ID (#Tag)', '8-Player Lobby Placement', 'Upload the final placement screen showing Riot ID and finishing position (1st-8th).', TRUE),

  -- 4. Racing & Arcade Action (8 games)
  ('asphalt-legends-unite', 'Asphalt Legends Unite', 'Racing & Arcade Action', 'Player ID / Name', 'Race / Time Trial', 'Upload the post-race results screen showing player name/ID, position, and time.', TRUE),
  ('mario-kart-8-dx', 'Mario Kart 8 Deluxe', 'Racing & Arcade Action', 'Nintendo Account / IGN', 'Grand Prix / Room', 'Upload the final standings/results screen showing player name and placement.', TRUE),
  ('gran-turismo-7', 'Gran Turismo 7', 'Racing & Arcade Action', 'PSN ID', 'Race / Qualifying', 'Upload the final race results or timing screen showing PSN ID and finishing position.', TRUE),
  ('tekken-8', 'Tekken 8', 'Racing & Arcade Action', 'Tekken ID / Platform Tag', 'FT2 / FT3 Set', 'Upload the final round/set result screen showing both players and set outcome.', TRUE),
  ('street-fighter-6', 'Street Fighter 6', 'Racing & Arcade Action', 'Fighter ID / CFN', 'FT2 / FT3 Set', 'Upload the final match/set result screen showing Fighter IDs and winner.', TRUE),
  ('super-smash-bros-ultimate', 'Super Smash Bros. Ultimate', 'Racing & Arcade Action', 'Tag / Display Name', '1v1 Stock / Time', 'Upload the post-match results screen showing player tags and winner.', TRUE),
  ('mortal-kombat-1', 'Mortal Kombat 1', 'Racing & Arcade Action', 'WB Play / Platform ID', 'FT2 / FT3 Set', 'Upload the final set/match victory screen showing both players and match result.', TRUE),
  ('f1-series', 'EA Sports F1', 'Racing & Arcade Action', 'EA ID / Racer Name', 'Race / Sprint', 'Upload the final classification screen showing racer name/ID and finishing position.', TRUE),

  -- 5. Card, Board & Competitive Casual (8 games)
  ('chess-com', 'Chess.com', 'Card, Board & Competitive Casual', 'Chess.com Username', 'Rapid / Blitz / Bullet Match', 'Upload the completed game result screen showing both usernames and final outcome.', TRUE),
  ('lichess', 'Lichess', 'Card, Board & Competitive Casual', 'Lichess Username', 'Standard / Timed Match', 'Upload the completed game result screen showing both Lichess usernames and result.', TRUE),
  ('ludo-king', 'Ludo King', 'Card, Board & Competitive Casual', 'Player Name / ID', '1v1 / 4P Match', 'Upload the final match standings screen showing player names and placement.', TRUE),
  ('8-ball-pool', '8 Ball Pool', 'Card, Board & Competitive Casual', 'Unique ID', '1v1 Match', 'Upload the end-of-match screen showing player IDs/names and match winner.', TRUE),
  ('hearthstone', 'Hearthstone', 'Card, Board & Competitive Casual', 'BattleTag', 'BO3 / Conquest Match', 'Upload the match result screen showing BattleTags and victory/defeat.', TRUE),
  ('marvel-snap', 'Marvel Snap', 'Card, Board & Competitive Casual', 'Player Name / ID', 'Friendly Battle / Cubes', 'Upload the final match/battle result screen showing player name and cubes/outcome.', TRUE),
  ('uno-mobile', 'UNO! Mobile', 'Card, Board & Competitive Casual', 'Player ID / Name', 'Match / Points Round', 'Upload the final match/round standings screen showing player name/ID and result.', TRUE),
  ('carrom-pool', 'Carrom Pool', 'Card, Board & Competitive Casual', 'Player ID / Name', '1v1 Match', 'Upload the final match result screen showing player names/IDs and winner.', TRUE)
ON CONFLICT (slug) DO NOTHING;

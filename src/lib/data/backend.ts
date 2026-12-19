import type {
  Calendar,
  DriverLite,
  NewsFeedRow,
  RaceDetail,
  ScoreRow,
  SeasonOdds,
  StageOddsRow,
  StoredResult,
} from "@/lib/queries";

/** Everything the app reads. src/lib/queries.ts wraps each call in a query; ./index.ts picks the backend. */
export interface Backend {
  drivers(): Promise<DriverLite[]>;
  news(): Promise<NewsFeedRow[]>;
  calendar(): Promise<Calendar>;
  /** Throws notFound() when the 2027 season has no such round. */
  race(round: number): Promise<RaceDetail>;
  /** Pre-season base odds from the Python model, 2027 races only, with each prediction's stored factors. */
  preSeasonOdds(driverIds: string[]): Promise<SeasonOdds>;
  /** The Python model's base odds for every 2027 race and stage, in id order. */
  seasonOdds(): Promise<StageOddsRow[]>;
  scores(): Promise<{ scores: ScoreRow[]; hasResults: boolean }>;
  results(raceId: string): Promise<{ race: StoredResult[]; sprint: StoredResult[] }>;
}

import type {
  Calendar,
  DriverLite,
  NewsFeedRow,
  RaceDetail,
  ScoreRow,
  StoredResult,
} from "@/lib/queries";

/** Everything the app reads. src/lib/queries.ts wraps each call in a query; ./index.ts picks the backend. */
export interface Backend {
  drivers(): Promise<DriverLite[]>;
  news(): Promise<NewsFeedRow[]>;
  calendar(): Promise<Calendar>;
  /** Throws notFound() when the 2027 season has no such round. */
  race(round: number): Promise<RaceDetail>;
  scores(): Promise<{ scores: ScoreRow[]; hasResults: boolean }>;
  results(raceId: string): Promise<{ race: StoredResult[]; sprint: StoredResult[] }>;
}

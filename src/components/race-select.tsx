import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { pad2 } from "@/lib/format";
import { raceKey } from "@/lib/replay";

/** The race picker of a page about past races, latest season first; `value` is a raceKey, or "" for none. */
export function RaceSelect({
  id,
  races,
  value,
  onChange,
}: {
  id: string;
  races: { season: number; round: number; name: string }[];
  value: string;
  onChange: (key: string) => void;
}) {
  const seasons = [...new Set(races.map((r) => r.season))].reverse();
  return (
    <div className="max-sm:w-full">
      <label htmlFor={id} className="label-caps">
        Race
      </label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="mt-1 w-full sm:w-72">
          <SelectValue placeholder="Choose a race" />
        </SelectTrigger>
        <SelectContent>
          {seasons.map((season) => (
            <SelectGroup key={season}>
              <SelectLabel className="num">{season}</SelectLabel>
              {races
                .filter((r) => r.season === season)
                .map((r) => (
                  <SelectItem key={raceKey(r)} value={raceKey(r)}>
                    <span className="num text-muted-foreground">
                      {r.season} R{pad2(r.round)}
                    </span>{" "}
                    {r.name}
                  </SelectItem>
                ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

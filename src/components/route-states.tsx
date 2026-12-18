import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  console.error(error);
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="label-caps">Signal lost</p>
      <h1 className="mt-2 text-3xl font-semibold">This page didn't load</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        The data feed didn't respond. Try again in a moment.
      </p>
      <Button
        className="mt-6"
        onClick={() => {
          void router.invalidate();
          reset();
        }}
      >
        Try again
      </Button>
    </div>
  );
}

export function NotFoundPanel({
  label,
  title,
  text,
}: {
  label: string;
  title: string;
  text: string;
}) {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="label-caps">{label}</p>
      <h1 className="mt-2 text-3xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{text}</p>
      <Button asChild className="mt-6">
        <Link to="/">Back to the season</Link>
      </Button>
    </div>
  );
}

export function RouteNotFound() {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="label-caps">Not on the calendar</p>
      <h1 className="mt-2 text-3xl font-semibold">Race not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">The 2027 season has 24 rounds.</p>
      <Button asChild className="mt-6">
        <Link to="/">Back to the season</Link>
      </Button>
    </div>
  );
}

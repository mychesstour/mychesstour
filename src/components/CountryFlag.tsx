import { CircleFlag } from "react-circle-flags";

const OWN_FLAGS = new Set(["my"]);

type Props = Omit<
  React.ComponentProps<typeof CircleFlag>,
  "countryCode" | "cdnUrl"
> & { country: string };

export function CountryFlag({ country, ...props }: Props) {
  const code = country.toLowerCase();
  return (
    <CircleFlag
      countryCode={code}
      cdnUrl={OWN_FLAGS.has(code) ? "/flags/" : undefined}
      {...props}
    />
  );
}

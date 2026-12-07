import type { Database as Generated } from "./database.types";

export type { Enums, Json, TablesUpdate } from "./database.types";
export { Constants } from "./database.types";

type NullableArgs<Fn> = Fn extends { Args: infer Args }
  ? string extends keyof Args
    ? Fn
    : Omit<Fn, "Args"> & { Args: { [K in keyof Args]: Args[K] | null } }
  : Fn;

type PublicSchema = Generated["public"];

export type Database = Omit<Generated, "public"> & {
  public: Omit<PublicSchema, "Functions"> & {
    Functions: {
      [Name in keyof PublicSchema["Functions"]]: NullableArgs<
        PublicSchema["Functions"][Name]
      >;
    };
  };
};

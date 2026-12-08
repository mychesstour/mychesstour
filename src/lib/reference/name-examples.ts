type NameExample = {
  onId: string;
  firstName: string;
  lastName: string;
  passport?: true;
};

type NameGroup = {
  id: "malay" | "chinese" | "indian" | "other";
  examples: NameExample[];
};

export const NAME_GROUPS: NameGroup[] = [
  {
    id: "malay",
    examples: [
      { onId: "AHMAD BIN ISMAIL", firstName: "Ahmad", lastName: "Ismail" },
      {
        onId: "NUR AISYAH BINTI ABDULLAH",
        firstName: "Nur Aisyah",
        lastName: "Abdullah",
      },
      {
        onId: "MOHD FAIZ BIN OSMAN",
        firstName: "Mohd Faiz",
        lastName: "Osman",
      },
    ],
  },
  {
    id: "chinese",
    examples: [
      { onId: "TAN WEI MING", firstName: "Wei Ming", lastName: "Tan" },
      { onId: "LIM MEI LING", firstName: "Mei Ling", lastName: "Lim" },
      {
        onId: "JASON WONG KAH HOE",
        firstName: "Jason Kah Hoe",
        lastName: "Wong",
      },
    ],
  },
  {
    id: "indian",
    examples: [
      { onId: "MUTHU A/L RAJAN", firstName: "Muthu", lastName: "Rajan" },
      {
        onId: "PRIYA A/P SUBRAMANIAM",
        firstName: "Priya",
        lastName: "Subramaniam",
      },
      {
        onId: "HARJIT SINGH A/L GURDEV SINGH",
        firstName: "Harjit Singh",
        lastName: "Gurdev Singh",
      },
    ],
  },
  {
    id: "other",
    examples: [
      { onId: "JIMMY ANAK JUGAH", firstName: "Jimmy", lastName: "Jugah" },
      {
        onId: "ROSALIND JUNIUS",
        firstName: "Rosalind",
        lastName: "Junius",
      },
      { onId: "SARAH D'CRUZ", firstName: "Sarah", lastName: "D'Cruz" },
      {
        onId: "NGUYEN VAN AN",
        firstName: "Van An",
        lastName: "Nguyen",
        passport: true,
      },
    ],
  },
];

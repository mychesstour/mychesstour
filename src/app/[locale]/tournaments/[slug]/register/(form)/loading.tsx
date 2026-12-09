import NavBar from "@/components/NavBar";
import RegisterFormSkeleton from "../_components/RegisterFormSkeleton";

export default function RegisterLoading() {
  return (
    <div className="bg-bg-base flex-1">
      <NavBar />
      <main className="mx-auto max-w-2xl px-6 py-10 md:px-10">
        <RegisterFormSkeleton />
      </main>
    </div>
  );
}

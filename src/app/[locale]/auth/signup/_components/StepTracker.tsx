import { useTranslations } from "next-intl";

export type Step = {
  label: string;
  state: "pending" | "current" | "done";
};

type StepTrackerProps = {
  steps: Step[];
};

export default function StepTracker({ steps }: StepTrackerProps) {
  const t = useTranslations("StepTracker");
  const tSignup = useTranslations("Auth.signup");
  return (
    <ol className="step-tracker" aria-label={tSignup("progress")}>
      {steps.map((step, index) => (
        <li
          key={step.label}
          className="flex items-center"
          aria-current={step.state === "current" ? "step" : undefined}
        >
          <div className="step">
            <div
              className={`step-circle${step.state === "current" ? " step-circle--current" : step.state === "done" ? " step-circle--done" : ""}`}
              aria-hidden="true"
            >
              {step.state === "done" ? "✓" : index + 1}
            </div>
            <span
              className={`step-label${step.state === "current" ? " step-label--current" : ""}`}
            >
              <span className="sr-only">
                {t("stepOf", { current: index + 1, total: steps.length })}{" "}
              </span>
              {step.label}
              <span className="sr-only">, {t(step.state)}</span>
            </span>
          </div>
          {index < steps.length - 1 && (
            <div
              className={`step-connector${step.state === "done" ? " step-connector--done" : ""}`}
              aria-hidden="true"
            />
          )}
        </li>
      ))}
    </ol>
  );
}

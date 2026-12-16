import type {
  StudyGrade,
  StudyPlan,
  StudyQuestion,
} from "../../contracts/src/study-workflow.ts";
import { studyText } from "./study-sources.ts";

type Fraction = { top: bigint; bottom: bigint };
type NumericCheck = Exclude<
  StudyPlan["questions"][number]["check"],
  { kind: "reference" | "review" }
>;
type Computed = Extract<StudyQuestion["answer"], { kind: "computed" }>;
const plain = (text: string) =>
  studyText(text).replaceAll("⁄", "/").replaceAll("−", "-");
const literal = String.raw`[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:\s*/\s*[+-]?\d+|\s*%)?`;
const inputNumber = new RegExp("^" + literal + "$", "u");
export const studyNumbers = (text: string) =>
  plain(text).match(
    new RegExp("(?<![A-Za-z0-9.])" + literal + "(?![A-Za-z0-9.])", "gu"),
  ) ?? [];

function fraction(top: bigint, bottom: bigint): Fraction {
  if (bottom === 0n) throw Error("Division by zero");
  let a = top < 0n ? -top : top,
    b = bottom < 0n ? -bottom : bottom;
  while (b !== 0n) [a, b] = [b, a % b];
  const divisor = bottom < 0n ? -a : a;
  return { top: top / divisor, bottom: bottom / divisor };
}

function readNumber(text: string): Fraction | undefined {
  const value = plain(text);
  if (value.length > 48 || !inputNumber.test(value)) return;
  const [left, denominator] = value.replace(/[,\s]/gu, "").split("/");
  const decimal = left.replace(/%$/u, "");
  const places = decimal.split(".")[1]?.length ?? 0;
  const bottom =
    denominator === undefined
      ? left.endsWith("%")
        ? 100n
        : 1n
      : BigInt(denominator);
  if (bottom)
    return fraction(
      BigInt(decimal.replace(".", "")),
      bottom * 10n ** BigInt(places),
    );
}

const add = (x: Fraction, y: Fraction) =>
  fraction(x.top * y.bottom + y.top * x.bottom, x.bottom * y.bottom);
const times = (x: Fraction, y: Fraction) =>
  fraction(x.top * y.top, x.bottom * y.bottom);
const div = (x: Fraction, y: Fraction) =>
  fraction(x.top * y.bottom, x.bottom * y.top);
const sum = (values: Fraction[]) => values.reduce(add);
const show = ({ top, bottom }: Fraction) =>
  bottom === 1n ? String(top) : top + "/" + bottom;
const compare = (a: Fraction, b: Fraction) => {
  const difference = a.top * b.bottom - b.top * a.bottom;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};

export function computeStudyAnswer(
  problem: string,
  check: NumericCheck,
): Computed {
  const tokens = studyNumbers(problem);
  const at = (index: number) => {
    const value = readNumber(tokens[index - 1] ?? "");
    if (!value) throw Error("Missing numeric operand");
    return value;
  };
  let result: Fraction, calculation: string;
  if (check.kind === "ratio") {
    const top = at(check.numerator),
      bottom = at(check.denominator);
    result = div(top, bottom);
    calculation = show(top) + " ÷ " + show(bottom);
  } else if (check.kind === "weighted-mean") {
    const groups = check.groups.map(({ weight, value }) => ({
      weight: at(weight),
      value: at(value),
    }));
    if (groups.some(({ weight }) => weight.top <= 0n))
      throw Error("Weights must be positive");
    const weights = sum(groups.map((group) => group.weight));
    result = div(
      sum(groups.map((group) => times(group.weight, group.value))),
      weights,
    );
    calculation =
      "(" +
      groups
        .map((group) => show(group.weight) + " × " + show(group.value))
        .join(" + ") +
      ") ÷ " +
      show(weights);
  } else {
    if (new Set(check.values).size !== check.values.length)
      throw Error("A numeric position was used more than once");
    const values = check.values.map(at);
    if (check.kind === "mean") {
      result = div(sum(values), fraction(BigInt(values.length), 1n));
      calculation = "(" + values.map(show).join(" + ") + ") ÷ " + values.length;
    } else {
      values.sort(compare);
      const middle = Math.floor(values.length / 2);
      result =
        values.length % 2
          ? values[middle]
          : div(add(values[middle - 1], values[middle]), fraction(2n, 1n));
      calculation = values.map(show).join(", ");
    }
  }
  return { kind: "computed", value: show(result), calculation };
}

export function gradeStudyAnswer(
  answer: string,
  expected: StudyQuestion["answer"],
): StudyGrade {
  if (expected.kind === "review") return "review";
  const actual = readNumber(answer),
    target = readNumber(expected.value);
  if (actual && target) return compare(actual, target) === 0 ? "match" : "miss";
  const left = studyText(answer).toLowerCase(),
    right = studyText(expected.value).toLowerCase();
  if (expected.kind === "reference" && left === right) return "match";
  if (
    expected.kind === "reference" &&
    /^[a-z]$/.test(left) &&
    /^[a-z]$/.test(right)
  )
    return "miss";
  return "review";
}

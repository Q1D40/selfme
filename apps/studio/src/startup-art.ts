// The artwork is always the shipped mark. These two invisible brushes only
// control how much of its silhouette is visible during the first stroke.
export function createStartupMark() {
  const svg = "http://www.w3.org/2000/svg";
  const mark = document.createElementNS(svg, "svg");
  mark.classList.add("startup-mark");
  mark.setAttribute("viewBox", "0 0 1000 1000");
  mark.style.maskImage = 'url("./brand/logo.svg")';
  const path = document.createElementNS(svg, "path");
  path.setAttribute(
    "d",
    "M817 396 V326 C817 234 743 164 650 164 H347 C245 164 182 234 182 326 C182 424 273 497 366 530 L554 600",
  );
  path.setAttribute("pathLength", "1");
  const second = path.cloneNode() as SVGPathElement;
  second.setAttribute("transform", "rotate(180 500 500)");
  mark.append(path, second);
  return mark;
}

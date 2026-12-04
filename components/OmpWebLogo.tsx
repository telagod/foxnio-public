import FoxnioLogo from "./FoxnioLogo";

/** Legacy component alias kept for compatibility; always renders the Foxnio brand emblem. */
export default function OmpWebLogo({
  size = 20,
  label = "FOXNIO logo",
}: {
  size?: number;
  label?: string;
}) {
  return <FoxnioLogo size={size} label={label} />;
}

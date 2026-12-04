"""Run finite TLC instances. Keep the TLA+ tools JAR outside the repository."""

import argparse
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jar", required=True, type=Path)
    parser.add_argument("--java", default="java")
    parser.add_argument("--logs", required=True, type=Path)
    parser.add_argument("--check-legacy", action="store_true")
    args = parser.parse_args()
    jar = args.jar.resolve(strict=True)
    args.logs.mkdir(parents=True, exist_ok=True)
    for config in sorted(Path(__file__).parent.glob("*.cfg")):
        model = config.stem
        fixed = config.read_text()
        cases = [(model, fixed, None)]
        if args.check_legacy and "Legacy = FALSE" in fixed:
            line = next(s for s in fixed.splitlines() if s.startswith("INVARIANT "))
            for prop in line.split()[1:]:
                # These bounds also hold under the older rules.
                if prop in {"FinishOnce", "Bounded"}:
                    continue
                old = fixed.replace("Legacy = FALSE", "Legacy = TRUE")
                cases.append((f"{model}-legacy-{prop}", old.replace(line, f"INVARIANT {prop}"), prop))
        for name, cfg, expected_failure in cases:
            with tempfile.TemporaryDirectory() as work:
                shutil.copy(config.with_suffix(".tla"), work)
                Path(work, f"{model}.cfg").write_text(cfg)
                command = [args.java, "-XX:+UseParallelGC", "-cp", str(jar),
                           "tlc2.TLC", "-workers", "1", "-config", f"{model}.cfg", f"{model}.tla"]
                log = args.logs / f"{name}.log"
                with log.open("w") as out:
                    result = subprocess.run(command, cwd=work, stdout=out, stderr=subprocess.STDOUT)
                output = log.read_text()
                if expected_failure:
                    ok = result.returncode == 12 and f"Invariant {expected_failure} is violated" in output
                else:
                    ok = result.returncode == 0 and "Model checking completed. No error has been found." in output
                if not ok:
                    raise SystemExit(f"{name} unexpected TLC result, see {log}")
                count = re.search(r"(\d+) distinct states found", output)
                outcome = "expected counterexample" if expected_failure else "passed"
                print(f"{name}: {outcome}, {count[1]} states", flush=True)


if __name__ == "__main__":
    main()

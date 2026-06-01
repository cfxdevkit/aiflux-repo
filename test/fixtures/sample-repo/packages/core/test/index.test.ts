import { greet } from "../src/index.js";

it("greets", () => {
  if (greet("x") !== "hello x") throw new Error("bad");
});

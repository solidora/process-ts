// Where the program starts, in production. Try it: echo "ana" | node greet-program.ts hi
import { createCurrentProcessProvider } from "@solidora/process";
import { greet } from "./greet.ts";

await greet(createCurrentProcessProvider().asNative().create());

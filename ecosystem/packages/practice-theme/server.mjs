import { kit } from "./kit.mjs";
import { theme } from "./app/theme.mjs";
kit.listen({ theme, root: new URL("./", import.meta.url), port: 4335 });

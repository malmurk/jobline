import { handleApi } from "@/server/http";
import { getServer } from "@/server/start";

const handle = async (request: Request) => handleApi(await getServer(), request);

export { handle as GET, handle as POST, handle as DELETE };

import { handleImageRequest } from "../server/imageOptimizer.js";

export default async function imageHandler(req, res) {
  await handleImageRequest(req, res);
}

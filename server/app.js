import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { errorHandler } from "./middleware/errorHandler.js";
import { notFound } from "./middleware/notFound.js";
import { createHealthRoutes } from "./routes/healthRoutes.js";

const REQUEST_BODY_LIMIT = "100kb";

function createCorsOptions(clientUrl) {
  return {
    credentials: true,
    origin(requestOrigin, callback) {
      const isAllowed = !requestOrigin || requestOrigin === clientUrl;
      callback(null, isAllowed);
    },
  };
}

export function createApp({ clientUrl, pool }) {
  const app = express();

  app.use(helmet());
  app.use(cors(createCorsOptions(clientUrl)));
  app.use(express.json({ limit: REQUEST_BODY_LIMIT }));
  app.use(express.urlencoded({ extended: false, limit: REQUEST_BODY_LIMIT }));
  app.use(cookieParser());

  app.use("/api", createHealthRoutes({ pool }));

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

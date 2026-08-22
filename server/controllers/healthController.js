export function createHealthController({ pool }) {
  return {
    getApiHealth(_request, response) {
      response.status(200).json({
        status: "ok",
        message: "Cosmic Beauty API is running",
      });
    },

    async getDatabaseHealth(_request, response) {
      try {
        const result = await pool.query("SELECT NOW() AS now");

        response.status(200).json({
          status: "ok",
          message: "PostgreSQL connection successful",
          databaseTime: result.rows[0].now,
        });
      } catch (error) {
        console.error("Database health check failed:", error.message);

        response.status(503).json({
          status: "error",
          message: "PostgreSQL connection failed",
        });
      }
    },
  };
}

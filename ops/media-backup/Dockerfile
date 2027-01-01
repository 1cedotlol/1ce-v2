# Node only: the job has no dependencies to install.
FROM node:24-slim
WORKDIR /job
COPY r2.mjs backup.mjs restore.mjs ./
USER node
CMD ["node", "backup.mjs"]

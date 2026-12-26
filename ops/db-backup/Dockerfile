# Same major version as the production database (PostgreSQL 18).
FROM postgres:18-trixie
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 backup.sh /usr/local/bin/backup.sh
USER postgres
ENTRYPOINT []
CMD ["/usr/local/bin/backup.sh"]

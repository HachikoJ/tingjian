FROM python:3.12-slim
WORKDIR /srv
RUN pip install --no-cache-dir fastapi==0.115.6 "uvicorn[standard]==0.34.0" zhconv==1.4.3
COPY musiclib/ /srv/musiclib/
ENV PYTHONPATH=/srv
ENV PLAYLIST=/srv/musiclib/playlist.tsv
EXPOSE 8001
CMD ["uvicorn", "musiclib.proxy_server:app", "--host", "0.0.0.0", "--port", "8001"]

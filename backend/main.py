from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routers import batch, deploy, simulate

app = FastAPI(
    title="Dynamic Occlusion Simulator",
    version="1.0.0",
    description="Multi-agent pursuit-evasion simulation engine with dynamic occlusions.",
)

# Include 127.0.0.1 — browsers treat it as a different origin than "localhost".
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
         "http://localhost:3001",
        "http://127.0.0.1:3001",
         "http://localhost:3002",
        "http://127.0.0.1:3002",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(simulate.router, prefix="/api")
app.include_router(deploy.router, prefix="/api")
app.include_router(batch.router, prefix="/api")


@app.get("/health")
def health():
    return {"status": "ok"}

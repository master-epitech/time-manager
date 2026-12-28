from fastapi import APIRouter

from app.api.routes import (
    absences,
    anomalies,
    audit,
    auth,
    clocking,
    config,
    dashboard,
    departments,
    health,
    notifications,
    organisation,
    planning,
    profiles,
    teams,
    users,
)

api_router = APIRouter()

api_router.include_router(health.router, tags=["Health"])
api_router.include_router(auth.router, tags=["Auth"])
api_router.include_router(users.router, tags=["Users"])
api_router.include_router(audit.router, tags=["Audit"])
api_router.include_router(profiles.router, tags=["Profiles"])
api_router.include_router(organisation.router, tags=["Organisation"])
api_router.include_router(departments.router, tags=["Departments"])
api_router.include_router(teams.router, tags=["Teams"])
api_router.include_router(clocking.router, tags=["Clocking"])
api_router.include_router(absences.router, tags=["Absences"])
api_router.include_router(anomalies.router, tags=["Anomalies & Corrections"])
api_router.include_router(planning.router, tags=["Planning"])
api_router.include_router(dashboard.router, tags=["Dashboard"])
api_router.include_router(notifications.router, tags=["Notifications"])
api_router.include_router(config.router, tags=["Configuration"])

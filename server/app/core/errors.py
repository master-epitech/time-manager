import logging
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)


class ApiError(Exception):
    """Erreur métier ou technique rendue au format du contrat."""

    status_code = 400
    code = "VALIDATION_ERROR"

    def __init__(self, message: str, *, code: str | None = None, details=None, headers=None):
        super().__init__(message)
        self.message = message
        if code:
            self.code = code
        self.details = details
        self.headers = headers or {}


class ValidationApiError(ApiError):
    status_code = 400
    code = "VALIDATION_ERROR"


class Unauthenticated(ApiError):
    status_code = 401
    code = "UNAUTHENTICATED"


class InvalidToken(ApiError):
    status_code = 401
    code = "INVALID_TOKEN"


class SessionExpired(ApiError):
    status_code = 401
    code = "SESSION_EXPIRED"


class Forbidden(ApiError):
    status_code = 403
    code = "FORBIDDEN"


class NotFound(ApiError):
    status_code = 404
    code = "NOT_FOUND"


class Conflict(ApiError):
    status_code = 409
    code = "CONFLICT"


class InvalidState(ApiError):
    status_code = 409
    code = "INVALID_STATE"


class BusinessRuleViolation(ApiError):
    status_code = 422
    code = "BUSINESS_RULE_VIOLATION"


class RateLimited(ApiError):
    status_code = 429
    code = "RATE_LIMITED"


class ServiceUnavailable(ApiError):
    status_code = 503
    code = "SERVICE_UNAVAILABLE"


def request_id_of(request: Request) -> str:
    return getattr(request.state, "request_id", str(uuid.uuid4()))


def error_response(request: Request, status_code: int, code: str, message: str, details=None, headers=None):
    payload = {
        "error": {"code": code, "message": message},
        "requestId": request_id_of(request),
    }
    if details:
        payload["error"]["details"] = details
    return JSONResponse(status_code=status_code, content=payload, headers=headers)


def register_exception_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError):
        return error_response(request, exc.status_code, exc.code, exc.message, exc.details, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError):
        details = []
        for err in exc.errors():
            location = [str(part) for part in err.get("loc", []) if part not in ("body", "query", "path")]
            details.append({"field": ".".join(location) or "body", "message": err.get("msg", "invalid")})
        return error_response(request, 400, "VALIDATION_ERROR", "Requête invalide", details)

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(request: Request, exc: StarletteHTTPException):
        mapping = {
            401: ("UNAUTHENTICATED", "Authentification requise"),
            403: ("FORBIDDEN", "Accès refusé"),
            404: ("NOT_FOUND", "Ressource introuvable"),
            405: ("METHOD_NOT_ALLOWED", "Méthode non autorisée"),
        }
        code, message = mapping.get(exc.status_code, ("HTTP_ERROR", str(exc.detail)))
        return error_response(request, exc.status_code, code, message, headers=getattr(exc, "headers", None))

    @app.exception_handler(Exception)
    async def handle_unexpected(request: Request, exc: Exception):
        logger.exception("Erreur non gérée (requestId=%s)", request_id_of(request))
        return error_response(request, 500, "INTERNAL_ERROR", "Erreur interne")

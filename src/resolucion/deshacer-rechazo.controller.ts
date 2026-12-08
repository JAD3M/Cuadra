import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import type { UsuarioAutenticado } from '../auth/tipos';
import { Permiso, UsuarioActual } from '../common/decorators/decoradores';
import { DeshacerRechazoService } from './deshacer-rechazo.service';
import {
  DeshacerRechazoDto,
  DeshacerRechazoRespuestaDto,
} from './dto/deshacer-rechazo.dto';

type Sesion = Extract<UsuarioAutenticado, { scope: 'sesion' }>;

/** Historia 5.10 (FR-14). Deshacer el rechazo de una propuesta. */
@ApiCookieAuth()
@Controller('conciliaciones')
export class DeshacerRechazoController {
  constructor(private readonly deshacerRechazo: DeshacerRechazoService) {}

  @Post(':id/deshacer-rechazo')
  @HttpCode(200)
  @Permiso('conciliaciones.deshacer_rechazo')
  @ApiOkResponse({ type: DeshacerRechazoRespuestaDto })
  @ApiBadRequestResponse({ description: 'Id inválido o motivo vacío.' })
  @ApiNotFoundResponse({ description: 'No existe en la empresa de la sesión.' })
  @ApiConflictResponse({ description: 'La conciliación no está rechazada.' })
  @ApiForbiddenResponse({
    description:
      'Ni quien rechazó ni administrador, o rol sin el permiso (auditor).',
  })
  deshacer(
    @UsuarioActual() usuario: Sesion,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() cuerpo: DeshacerRechazoDto,
    @Req() solicitud: Request,
  ): Promise<DeshacerRechazoRespuestaDto> {
    return this.deshacerRechazo.deshacer(usuario.companyId, id, cuerpo.motivo, {
      userId: usuario.userId,
      ip: solicitud.ip,
      userAgent: solicitud.headers['user-agent'],
      metodo: solicitud.method,
      ruta: solicitud.path,
    });
  }
}

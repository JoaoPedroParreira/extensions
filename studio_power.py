"""Proteção temporária contra suspensão por inatividade; não altera o plano de energia do Windows."""
import ctypes
import os
import threading
import time

ES_CONTINUOUS = 0x80000000
ES_SYSTEM_REQUIRED = 0x00000001


def execution_required(required):
    """Mantém apenas o sistema acordado; o ecrã pode apagar-se e o pedido desaparece ao fechar."""
    if os.name != 'nt':
        return True
    function = ctypes.windll.kernel32.SetThreadExecutionState
    function.argtypes = [ctypes.c_uint]
    function.restype = ctypes.c_uint
    return bool(function(ES_CONTINUOUS | (ES_SYSTEM_REQUIRED if required else 0)))


class WorkAwake:
    """Adquire e liberta o pedido na mesma thread, só enquanto existir trabalho autorizado."""
    def __init__(self, busy, notify=None, resumed=None, interval=5, setter=None, clock=time.time):
        """Permite testar relógio/API sem suspender o portátil ou alterar configurações reais."""
        self.busy, self.notify, self.resumed = busy, notify or (lambda *args: None), resumed or (lambda: None)
        self.interval, self.setter, self.clock = interval, setter or execution_required, clock
        self.stop_event = threading.Event()
        self.changed = threading.Event()
        self.thread = None
        self.held = False
        self.last_at = None
        self.error_reported = False

    def start(self):
        """Inicia um único worker leve; nenhuma chamada Tk é feita a partir dele."""
        if self.thread is None:
            self.thread = threading.Thread(target=self.run, name='studio-power', daemon=True)
            self.thread.start()
        return self

    def step(self):
        """Observa uma interrupção longa e renova o pedido de execução ao regressar."""
        now = self.clock()
        gap = now - self.last_at if self.last_at is not None else 0
        self.last_at = now
        if gap > max(30, self.interval * 4):
            self.notify('execution_resumed', {'gap_seconds': round(gap)})
            self.resumed()
        wanted = bool(self.busy())
        if wanted != self.held or wanted and gap > 30:
            if self.setter(wanted):
                self.held = wanted
                self.error_reported = False
                self.notify('sleep_prevention', {'active': wanted, 'screen_can_turn_off': True})
            elif not self.error_reported:
                self.error_reported = True
                self.notify('sleep_prevention_error', {'message': 'O Windows não confirmou a proteção contra suspensão automática.'})

    def run(self):
        """Mantém as chamadas Win32 na mesma thread e liberta a proteção mesmo perante um erro."""
        try:
            while not self.stop_event.is_set():
                try:
                    self.step()
                except Exception as error:
                    if not self.error_reported:
                        self.error_reported = True
                        self.notify('sleep_prevention_error', {'message': str(error)})
                self.changed.wait(self.interval)
                self.changed.clear()
        finally:
            if self.held:
                self.setter(False)
                self.held = False

    def refresh(self):
        """Acorda só a vigia, sem simular rato/teclado ou impedir o bloqueio do ecrã."""
        self.changed.set()

    def close(self):
        """Termina a vigia e deixa o plano de energia normal voltar a aplicar-se."""
        self.stop_event.set()
        self.changed.set()
        if self.thread and self.thread is not threading.current_thread():
            self.thread.join(timeout=2)

    def __enter__(self):
        """Liberta a proteção do host mesmo quando stdin termina ou chega um frame inválido."""
        return self.start()

    def __exit__(self, *_):
        """Termina a proteção no mesmo worker que a adquiriu."""
        self.close()

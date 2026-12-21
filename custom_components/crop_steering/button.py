"""Buttons for PHASE Control: "Mix a Batch Now", "Relearn Leak Check" and "Clear Leak Warning" for the
room's reservoir, and a "Test Shot" and a "Relearn Peak" for each zone.

Pressing one does nothing here. Home Assistant records when it was pressed as the button's state, and
the controller app, which reads that, acts the next time it looks: Mix a Batch Now refills, mixes and
doses the reservoir (feed.py); a zone's Test Shot waters that zone for 10 seconds, to check that
watering works. Each is a request, not a command: the controller only acts while the room's watering
switch is on and nothing else is in the way, and says so if it cannot. A zone's Relearn Peak has the
controller's Auto setpoints forget the peak it learned for the zone, which waters nothing. The room's
Relearn Leak Check has the controller's leak check forget how far the room's shots usually take the
reservoir down, and learn it again from the next three shots. That ends a leak hold too, and waters
nothing. The room's Clear Leak Warning has the leak check end its warning about one shot, and keep what
it has learned. A notification of that warning on a phone has a button that presses it.
"""

from __future__ import annotations

import logging

from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import CONF_NUM_ZONES, DOMAIN, PRODUCT_NAME, SOFTWARE_VERSION
from .room import room_prefix, zone_device_name

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddEntitiesCallback,
) -> None:
    config = hass.data.get(DOMAIN, {}).get(entry.entry_id, {})
    zones = config.get(CONF_NUM_ZONES, 1) if isinstance(config, dict) else 1
    async_add_entities(
        [
            CropSteeringMixBatchButton(entry),
            CropSteeringRelearnLeakButton(entry),
            CropSteeringClearLeakWarningButton(entry),
            *(CropSteeringTestShotButton(entry, zone) for zone in range(1, zones + 1)),
            *(CropSteeringRelearnButton(entry, zone) for zone in range(1, zones + 1)),
        ]
    )


class CropSteeringMixBatchButton(ButtonEntity):
    _attr_icon = "mdi:beaker-plus-outline"

    def __init__(self, entry: ConfigEntry) -> None:
        self._entry = entry
        self._attr_unique_id = f"{DOMAIN}_{entry.entry_id}_mix_batch"
        self._attr_name = "Mix a Batch Now"
        self._attr_object_id = f"{DOMAIN}_{room_prefix(entry)}mix_batch"
        # An explicit entity_id is the suggestion Home Assistant uses at first registration.
        self.entity_id = f"button.{self._attr_object_id}"

    @property
    def device_info(self) -> DeviceInfo:
        return DeviceInfo(
            identifiers={(DOMAIN, self._entry.entry_id)},
            name=PRODUCT_NAME,
            manufacturer="Home Assistant Community",
            model="Professional Irrigation Controller",
            sw_version=SOFTWARE_VERSION,
        )

    async def async_press(self) -> None:
        _LOGGER.info(
            "Nutrient batch requested for %s", room_prefix(self._entry) or "the room"
        )


class CropSteeringRelearnLeakButton(ButtonEntity):
    """The room's Relearn Leak Check: the controller app's leak check forgets how far the room's shots
    usually take its reservoir down, and the next three shots teach it again, none judged until then. For
    when shots that gave no water taught it too little (a pump that lost its prime), or the room's shots
    changed. A leak hold and the check's warnings end with it."""

    _attr_icon = "mdi:restore"

    def __init__(self, entry: ConfigEntry) -> None:
        self._entry = entry
        self._attr_unique_id = f"{DOMAIN}_{entry.entry_id}_relearn_leak_check"
        self._attr_name = "Relearn Leak Check"
        self._attr_object_id = f"{DOMAIN}_{room_prefix(entry)}relearn_leak_check"
        self.entity_id = f"button.{self._attr_object_id}"

    @property
    def device_info(self) -> DeviceInfo:
        return DeviceInfo(
            identifiers={(DOMAIN, self._entry.entry_id)},
            name=PRODUCT_NAME,
            manufacturer="Home Assistant Community",
            model="Professional Irrigation Controller",
            sw_version=SOFTWARE_VERSION,
        )

    async def async_press(self) -> None:
        _LOGGER.info(
            "Relearning the leak check asked for %s",
            room_prefix(self._entry) or "the room",
        )


class CropSteeringClearLeakWarningButton(ButtonEntity):
    """The room's Clear Leak Warning: the controller app's leak check ends its warning about a shot that
    took far more from the reservoir than usual (CS-708) or almost nothing (CS-710), and judges the next
    shot by what it has learned, which it keeps. For when someone has looked and nothing is wrong. A
    leak hold (CS-709) doesn't end with it."""

    _attr_icon = "mdi:bell-check-outline"

    def __init__(self, entry: ConfigEntry) -> None:
        self._entry = entry
        self._attr_unique_id = f"{DOMAIN}_{entry.entry_id}_clear_leak_warning"
        self._attr_name = "Clear Leak Warning"
        self._attr_object_id = f"{DOMAIN}_{room_prefix(entry)}clear_leak_warning"
        self.entity_id = f"button.{self._attr_object_id}"

    @property
    def device_info(self) -> DeviceInfo:
        return DeviceInfo(
            identifiers={(DOMAIN, self._entry.entry_id)},
            name=PRODUCT_NAME,
            manufacturer="Home Assistant Community",
            model="Professional Irrigation Controller",
            sw_version=SOFTWARE_VERSION,
        )

    async def async_press(self) -> None:
        _LOGGER.info(
            "Clearing the leak check's warning asked for %s",
            room_prefix(self._entry) or "the room",
        )


class CropSteeringTestShotButton(ButtonEntity):
    """A zone's Test Shot: the controller app waters the zone for 10 seconds, through every check a
    shot passes but a held grow plan's. Its water counts toward the day's; it is not a ramp shot.
    """

    _attr_icon = "mdi:water-check-outline"

    def __init__(self, entry: ConfigEntry, zone: int) -> None:
        self._entry, self._zone = entry, zone
        self._attr_unique_id = f"{DOMAIN}_{entry.entry_id}_zone_{zone}_test_shot"
        self._attr_name = f"Zone {zone} Test Shot"
        self._attr_object_id = f"{DOMAIN}_{room_prefix(entry)}zone_{zone}_test_shot"
        self.entity_id = f"button.{self._attr_object_id}"

    @property
    def device_info(self) -> DeviceInfo:
        return DeviceInfo(
            identifiers={(DOMAIN, f"{self._entry.entry_id}_zone_{self._zone}")},
            name=zone_device_name(self._entry, self._zone),
            manufacturer="Home Assistant Community",
            model="Zone Controller",
            sw_version=SOFTWARE_VERSION,
        )

    async def async_press(self) -> None:
        _LOGGER.info(
            "Test shot requested for zone %s of %s",
            self._zone,
            room_prefix(self._entry) or "the room",
        )


class CropSteeringRelearnButton(ButtonEntity):
    """A zone's Relearn Peak: the controller app's Auto setpoints forgets the peak it learned for the
    zone, after the plants or the probe changed (a defoliation, a transplant, a probe moved). The
    zone's next ramp stops where the substrate stops taking water, and that is its peak from then on.
    What else it learned stays: how much a shot lifts the zone and how fast it dries."""

    _attr_icon = "mdi:restore"

    def __init__(self, entry: ConfigEntry, zone: int) -> None:
        self._entry, self._zone = entry, zone
        self._attr_unique_id = f"{DOMAIN}_{entry.entry_id}_zone_{zone}_relearn_peak"
        self._attr_name = f"Zone {zone} Relearn Peak"
        self._attr_object_id = f"{DOMAIN}_{room_prefix(entry)}zone_{zone}_relearn_peak"
        self.entity_id = f"button.{self._attr_object_id}"

    @property
    def device_info(self) -> DeviceInfo:
        return DeviceInfo(
            identifiers={(DOMAIN, f"{self._entry.entry_id}_zone_{self._zone}")},
            name=zone_device_name(self._entry, self._zone),
            manufacturer="Home Assistant Community",
            model="Zone Controller",
            sw_version=SOFTWARE_VERSION,
        )

    async def async_press(self) -> None:
        _LOGGER.info(
            "Relearning the peak asked for zone %s of %s",
            self._zone,
            room_prefix(self._entry) or "the room",
        )
